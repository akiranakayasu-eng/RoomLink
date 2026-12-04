import AppKit
import AVFoundation
import CoreImage
import SwiftUI
import Vision

final class Camera: NSObject, ObservableObject, Identifiable, AVCaptureVideoDataOutputSampleBufferDelegate {
    let id: String
    let name: String
    let device: AVCaptureDevice?
    @Published private(set) var frame: CGImage?
    @Published private(set) var faces: [Face] = []
    @Published private(set) var status = "準備中"
    private let captureQueue = DispatchQueue(label: "roomlink.frames", qos: .userInitiated)
    private static let sessionQueue = DispatchQueue(label: "roomlink.sessions", qos: .userInitiated)
    private static let visionQueue = DispatchQueue(label: "roomlink.vision", qos: .utility)
    private static let imageContext = CIContext(options: [.cacheIntermediates: false])
    private let session = AVCaptureSession()
    private var lastFrame = 0.0
    private var lastAnalysis = 0.0
    private let pending = DispatchSemaphore(value: 1)
    private var tracker = FaceTracker()
    private var lastPublished = 0.0

    init(device: AVCaptureDevice) {
        self.device = device
        self.id = device.uniqueID
        self.name = device.localizedName
        super.init()
    }

    init(demo: Int) {
        device = nil
        id = "demo-\(demo)"
        name = "デモ \(demo + 1)"
        super.init()
        let colors: [NSColor] = [.systemTeal, .systemIndigo, .systemOrange, .systemPurple, .systemBlue, .systemPink]
        let image = NSImage(size: NSSize(width: 640, height: 480), flipped: false) { rect in
            colors[demo % colors.count].setFill()
            rect.fill()
            let label = NSAttributedString(string: "カメラ \(demo + 1)", attributes: [
                .font: NSFont.systemFont(ofSize: 52, weight: .semibold), .foregroundColor: NSColor.white
            ])
            label.draw(at: CGPoint(x: (640 - label.size().width) / 2, y: 214))
            return true
        }
        frame = image.cgImage(forProposedRect: nil, context: nil, hints: nil)
        status = "デモ"
    }

    func start() {
        guard let device else { return }
        Self.sessionQueue.async {
            do {
                let input = try AVCaptureDeviceInput(device: device)
                let output = AVCaptureVideoDataOutput()
                output.alwaysDiscardsLateVideoFrames = true
                output.videoSettings = [
                    kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
                ]
                self.session.beginConfiguration()
                if self.session.canSetSessionPreset(.vga640x480) { self.session.sessionPreset = .vga640x480 }
                else if self.session.canSetSessionPreset(.medium) { self.session.sessionPreset = .medium }
                guard self.session.canAddInput(input) else {
                    self.session.commitConfiguration()
                    DispatchQueue.main.async { self.status = "カメラを開けません" }
                    return
                }
                self.session.addInput(input)
                guard self.session.canAddOutput(output) else {
                    self.session.removeInput(input)
                    self.session.commitConfiguration()
                    DispatchQueue.main.async { self.status = "映像出力を追加できません" }
                    return
                }
                self.session.addOutput(output)
                output.setSampleBufferDelegate(self, queue: self.captureQueue)
                self.session.commitConfiguration()
                if device.activeFormat.videoSupportedFrameRateRanges.contains(where: { $0.minFrameRate <= 15 && $0.maxFrameRate >= 15 }),
                   (try? device.lockForConfiguration()) != nil {
                    let duration = CMTime(value: 1, timescale: 15)
                    device.activeVideoMinFrameDuration = duration
                    device.activeVideoMaxFrameDuration = duration
                    device.unlockForConfiguration()
                }
                self.session.startRunning()
                DispatchQueue.main.async {
                    self.status = self.session.isRunning ? "映像待ち" : "起動できません"
                }
            } catch {
                DispatchQueue.main.async { self.status = error.localizedDescription }
            }
        }
    }

    func stop() {
        Self.sessionQueue.async {
            if self.session.isRunning { self.session.stopRunning() }
            self.session.outputs.compactMap { $0 as? AVCaptureVideoDataOutput }
                .forEach { $0.setSampleBufferDelegate(nil, queue: nil) }
        }
    }

    func captureOutput(_ output: AVCaptureOutput, didOutput sampleBuffer: CMSampleBuffer, from connection: AVCaptureConnection) {
        let now = ProcessInfo.processInfo.systemUptime
        guard now - lastFrame >= 1.0 / 13, let buffer = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
        lastFrame = now
        let source = CIImage(cvPixelBuffer: buffer)
        let scale = min(1, 640 / source.extent.width)
        let resized = source.transformed(by: CGAffineTransform(scaleX: scale, y: scale))
        guard let image = Self.imageContext.createCGImage(resized, from: resized.extent.integral) else { return }
        DispatchQueue.main.async {
            self.lastPublished = now
            self.frame = image
            if self.status != "入力中" { self.status = "入力中" }
        }
        guard now - lastAnalysis >= 0.27, pending.wait(timeout: .now()) == .success else { return }
        lastAnalysis = now
        Self.visionQueue.async {
            defer { self.pending.signal() }
            guard ProcessInfo.processInfo.systemUptime - now < 0.75 else { return }
            self.analyze(image, now: now)
        }
    }

    func markStale(at now: TimeInterval) {
        if device != nil, frame != nil, now - lastPublished > 2.5 {
            frame = nil
            faces = []
            status = "映像が途切れました"
        }
    }

    private func analyze(_ image: CGImage, now: TimeInterval) {
        let request = VNDetectFaceLandmarksRequest()
        guard (try? VNImageRequestHandler(cgImage: image).perform([request])) != nil else { return }
        let observations = (request.results ?? []).compactMap { observation -> Face? in
            let box = observation.boundingBox
            guard box.width >= 0.035 else { return nil }
            let landmarks = observation.landmarks
            let aperture = FaceTracker.aperture(
                for: landmarks?.innerLips?.normalizedPoints ?? [],
                leftEye: landmarks?.leftEye?.normalizedPoints ?? [],
                rightEye: landmarks?.rightEye?.normalizedPoints ?? []
            )
            return Face(box: box, aperture: aperture)
        }
        let result = tracker.update(observations, at: now)
        DispatchQueue.main.async { self.faces = result }
    }
}

struct Focus: Equatable {
    let camera: String
    let face: UUID?
}

final class RoomModel: ObservableObject {
    @Published var devices: [AVCaptureDevice] = []
    @Published var selection = Set<String>()
    @Published var cameras: [Camera] = []
    @Published var mode = Mode.auto {
        didSet { if mode == .auto { focus = nil; candidate = nil } }
    }
    @Published var focus: Focus?
    @Published var info = ""
    @Published var useAudio = false
    @Published var voice = false
    @Published var diagnostics = false
    @Published var link: URL?
    @Published var shareStatus = ""
    enum Mode: String, CaseIterable { case auto = "自動", overview = "全体", manual = "手動" }
    private var timer: Timer?
    private var candidate: Focus?
    private var candidateSince = 0.0
    private var lastMotion = 0.0
    private let audio = AVAudioEngine()
    private var audioTap = false
    private var audioGeneration = UUID()
    private var lastSound = 0.0
    private var process: Process?

    init() {
        refresh()
        timer = Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { [weak self] _ in self?.tick() }
        NotificationCenter.default.addObserver(forName: NSApplication.willTerminateNotification, object: nil, queue: .main) { [weak self] _ in
            if let process = self?.process, process.isRunning { process.terminate() }
        }
    }

    func refresh() {
        devices = AVCaptureDevice.DiscoverySession(deviceTypes: [.builtInWideAngleCamera, .externalUnknown],
                                                   mediaType: .video, position: .unspecified).devices
        selection.formIntersection(devices.map(\.uniqueID))
    }

    func live() {
        let selected = devices.filter { selection.contains($0.uniqueID) }.prefix(6)
        guard !selected.isEmpty else { info = "使用するカメラを選んでください。"; return }
        AVCaptureDevice.requestAccess(for: .video) { granted in
            DispatchQueue.main.async {
                guard granted else { self.info = "システム設定で RoomLink のカメラ利用を許可してください。"; return }
                self.install(selected.map { Camera(device: $0) })
                self.cameras.forEach { $0.start() }
            }
        }
    }

    func install(_ feeds: [Camera]) {
        cameras.forEach { $0.stop() }
        cameras = feeds
        mode = .auto
        focus = nil
        info = feeds.isEmpty ? "" : "\(feeds.count) 台を表示"
    }

    func choose(_ camera: Camera, face: UUID? = nil) {
        mode = .manual
        focus = Focus(camera: camera.id, face: face)
    }

    func audioChanged(_ enabled: Bool) {
        let generation = UUID()
        audioGeneration = generation
        if !enabled {
            if audioTap { audio.inputNode.removeTap(onBus: 0); audio.stop(); audioTap = false }
            voice = false
            lastSound = 0
            return
        }
        AVCaptureDevice.requestAccess(for: .audio) { [weak self] granted in
            DispatchQueue.main.async { [weak self] in
                guard let self else { return }
                guard self.audioGeneration == generation, self.useAudio else { return }
                guard granted else {
                    self.info = "システム設定で RoomLink のマイク利用を許可してください。"
                    self.useAudio = false
                    return
                }
                let input = self.audio.inputNode
                let format = input.outputFormat(forBus: 0)
                guard format.channelCount > 0, format.sampleRate > 0 else {
                    self.info = "システム設定でマイク入力を選んでください。"
                    self.useAudio = false
                    return
                }
                input.installTap(onBus: 0, bufferSize: 2048, format: format) { [weak model = self] buffer, _ in
                    guard let samples = buffer.floatChannelData, buffer.frameLength > 0 else { return }
                    let stride = buffer.stride
                    let frames = Int(buffer.frameLength)
                    let channels = Int(buffer.format.channelCount)
                    var energy: Float = 0
                    for channel in 0..<channels {
                        let pointer = buffer.format.isInterleaved ? samples[0].advanced(by: channel) : samples[channel]
                        for index in 0..<frames { let x = pointer[index * stride]; energy += x * x }
                    }
                    if energy / Float(frames * channels) > 0.00009 {
                        DispatchQueue.main.async { [weak model] in
                            guard model?.audioGeneration == generation else { return }
                            model?.lastSound = ProcessInfo.processInfo.systemUptime
                        }
                    }
                }
                do {
                    try self.audio.start()
                    self.audioTap = true
                } catch {
                    input.removeTap(onBus: 0)
                    self.info = "マイクの音量を取得できません。"
                    self.useAudio = false
                }
            }
        }
    }

    private func tick() {
        let now = ProcessInfo.processInfo.systemUptime
        cameras.forEach { $0.markStale(at: now) }
        let audible = audioTap && now - lastSound < 0.7
        if audible != voice { voice = audible }
        guard mode == .auto else { return }
        let ranked = cameras.flatMap { camera in camera.faces.map {
            (Focus(camera: camera.id, face: $0.id), $0.motion)
        } }.sorted { $0.1 > $1.1 }
        guard (!useAudio || audible), let (best, strength) = ranked.first, strength > FaceTracker.motionThreshold else {
            candidate = nil
            if focus != nil && now - lastMotion > 4 { focus = nil }
            return
        }
        if focus == best || focus == nil { lastMotion = now }
        if candidate != best {
            candidate = best
            candidateSince = now
        }
        if now - candidateSince >= 1.0, focus != best {
            focus = best
            lastMotion = now
        }
    }

    private func restrictConfigPermissions(_ config: URL, using files: FileManager) throws {
        let paths: [(URL, FileAttributeType, Int)] = [
            (config.deletingLastPathComponent(), .typeDirectory, 0o700),
            (config, .typeRegular, 0o600)
        ]
        for (url, type, mode) in paths {
            let attributes = try files.attributesOfItem(atPath: url.path)
            guard attributes[.type] as? FileAttributeType == type,
                  (attributes[.ownerAccountID] as? NSNumber)?.uint32Value == getuid() else {
                throw CocoaError(.fileReadNoPermission)
            }
            if (attributes[.posixPermissions] as? NSNumber)?.intValue != mode {
                try files.setAttributes([.posixPermissions: mode], ofItemAtPath: url.path)
            }
        }
    }

    func openSharing() {
        if let link { NSWorkspace.shared.open(link); return }
        guard process == nil else { return }
        let env = ProcessInfo.processInfo.environment
        let locations = [env["ROOMLINK_NODE"], "/opt/homebrew/bin/node", "/usr/local/bin/node"].compactMap { $0 }
        guard let node = locations.first(where: { FileManager.default.isExecutableFile(atPath: $0) }),
              let script = Bundle.main.url(forResource: "server", withExtension: "mjs", subdirectory: "web") else {
            shareStatus = "会議室のMacに Node.js 22 以上をインストールしてください。"
            return
        }
        let task = Process()
        task.executableURL = URL(fileURLWithPath: node)
        task.arguments = [script.path]
        let files = FileManager.default
        let config = files.homeDirectoryForCurrentUser
            .appendingPathComponent("Library/Application Support/RoomLink/config.json")
        let minutesKeys: Set<String> = [
            "ANTHROPIC_API_KEY", "OPENAI_API_KEY", "ROOMLINK_STT", "ROOMLINK_WHISPER_CMD",
            "ROOMLINK_FFMPEG", "ROOMLINK_SUMMARY_MODEL", "ROOMLINK_MEETINGS_DIR",
            "ROOMLINK_AUDIO_KEEP_DAYS", "ROOMLINK_DELETE_AUDIO"
        ]
        var settings = env
        if files.fileExists(atPath: config.path) {
            do {
                try restrictConfigPermissions(config, using: files)
                let json = try JSONSerialization.jsonObject(with: Data(contentsOf: config))
                if let minutes = json as? [String: String] {
                    settings.merge(minutes.filter { minutesKeys.contains($0.key) }) { _, new in new }
                }
                guard let values = json as? [String: String] else { throw CocoaError(.fileReadCorruptFile) }
                settings.merge(values.filter { ["ROOMLINK_URL", "ROOMLINK_CERT", "ROOMLINK_KEY", "ROOMLINK_BIND", "ROOMLINK_LOCAL_PORT", "ROOMLINK_ICE_SERVERS"].contains($0.key) }) { _, new in new }
            } catch {
                shareStatus = "RoomLink の config.json を読み取れません。"
                return
            }
        }
        task.environment = settings
        let stdout = Pipe()
        let stderr = Pipe()
        task.standardOutput = stdout
        task.standardError = stderr
        task.terminationHandler = { [weak self] _ in
            let diagnostic = String(decoding: stderr.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
                .split(separator: "\n").first.map(String.init)
            DispatchQueue.main.async {
                self?.process = nil
                self?.link = nil
                self?.shareStatus = diagnostic ?? "画面共有サーバーを停止しました。"
            }
        }
        stdout.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let data = handle.availableData
            handle.readabilityHandler = nil
            guard let result = (try? JSONSerialization.jsonObject(with: data)) as? [String: String],
                  let room = result["room"], let url = URL(string: room) else { return }
            DispatchQueue.main.async {
                guard self?.process === task else { return }
                self?.link = url
                self?.shareStatus = "共有モニターを開きました。"
                NSWorkspace.shared.open(url)
            }
        }
        do {
            process = task
            shareStatus = "画面共有を起動中…"
            try task.run()
        } catch {
            process = nil
            shareStatus = error.localizedDescription
        }
    }
}

struct CameraImage: View {
    @ObservedObject var camera: Camera
    var faceID: UUID?
    var label = false
    var showFaceBoxes = false

    private var image: CGImage? {
        guard let original = camera.frame else { return nil }
        guard let faceID, let face = camera.faces.first(where: { $0.id == faceID }) else { return original }
        let box = face.cropBox
        let width = CGFloat(original.width)
        let height = CGFloat(original.height)
        let cropWidth = min(width, max(width * 0.37, box.width * width * 3.1))
        let cropHeight = min(height, max(height * 0.47, box.height * height * 2.45))
        let x = min(width - cropWidth, max(0, box.midX * width - cropWidth / 2))
        let y = min(height - cropHeight, max(0, (1 - box.midY) * height - cropHeight * 0.40))
        return original.cropping(to: CGRect(x: x, y: y, width: cropWidth, height: cropHeight).integral) ?? original
    }

    var body: some View {
        GeometryReader { proxy in
            ZStack(alignment: .bottomLeading) {
                Color.black
                if let image {
                    Image(decorative: image, scale: 1).resizable().scaledToFit()
                        .frame(width: proxy.size.width, height: proxy.size.height)
                    if showFaceBoxes {
                        let scale = min(proxy.size.width / CGFloat(image.width), proxy.size.height / CGFloat(image.height))
                        let fitted = CGSize(width: CGFloat(image.width) * scale, height: CGFloat(image.height) * scale)
                        let margin = CGPoint(x: (proxy.size.width - fitted.width) / 2, y: (proxy.size.height - fitted.height) / 2)
                        ForEach(Array(camera.faces.sorted(by: { $0.box.midX < $1.box.midX }).enumerated()), id: \.element.id) { index, face in
                            let active = face.motion > FaceTracker.motionThreshold
                            Rectangle().strokeBorder(active ? .orange : .green, lineWidth: 2)
                                .overlay(alignment: .topLeading) {
                                    Text("\(index + 1)").font(.caption2.monospacedDigit().bold())
                                        .padding(2).foregroundColor(.black).background(active ? .orange : .green)
                                }
                                .frame(width: face.box.width * fitted.width, height: face.box.height * fitted.height)
                                .position(x: margin.x + face.box.midX * fitted.width,
                                          y: margin.y + (1 - face.box.midY) * fitted.height)
                                .accessibilityHidden(true)
                        }
                    }
                } else {
                    Text(camera.status).foregroundColor(.white).frame(maxWidth: .infinity, maxHeight: .infinity)
                }
                if label {
                    Text(camera.name).font(.caption2).lineLimit(1).padding(4).foregroundColor(.white).background(.black.opacity(0.75))
                }
            }
        }
    }
}

struct CameraControls: View {
    @ObservedObject var camera: Camera
    @ObservedObject var model: RoomModel
    var body: some View {
        let faces = camera.faces.sorted { $0.box.midX < $1.box.midX }
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                CameraImage(camera: camera, showFaceBoxes: model.diagnostics)
                    .frame(width: model.diagnostics ? 288 : 104, height: model.diagnostics ? 180 : 65)
                VStack(alignment: .leading, spacing: 5) {
                    Text(camera.name).lineLimit(1)
                    Text(camera.status).font(.caption).foregroundStyle(.secondary)
                    if model.diagnostics {
                        Text("検出した顔 \(faces.count) 人").font(.caption)
                        ForEach(Array(faces.enumerated()), id: \.element.id) { index, face in
                            let selected = model.mode != .overview && model.focus == Focus(camera: camera.id, face: face.id)
                            let opening = face.aperture.map { String(format: "%.3f", $0) } ?? "–"
                            let movement = String(format: "%.3f", face.motion)
                            Text("\(index + 1)  開き \(opening)  動き \(movement)\(selected ? "  表示中" : "")")
                                .font(.caption.monospacedDigit())
                        }
                    }
                }
                Spacer(minLength: 0)
                Menu("固定") {
                    Button("カメラ全体") { model.choose(camera) }
                    ForEach(Array(faces.enumerated()), id: \.element.id) { index, face in
                        Button("左から \(index + 1) 人目") { model.choose(camera, face: face.id) }
                    }
                }.frame(width: 102)
            }
        }
    }
}

struct Controls: View {
    @ObservedObject var model: RoomModel
    @Environment(\.openWindow) private var openWindow

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                HStack {
                    Text("RoomLink").font(.largeTitle.bold())
                    Spacer()
                    Button("会議映像を開く") { openWindow(id: "program") }
                }
                GroupBox("会議室の画面共有") {
                    HStack {
                        Button("共有モニターを開く") { model.openSharing() }
                        Text(model.shareStatus).foregroundStyle(.secondary).textSelection(.enabled)
                        Spacer()
                    }.padding(.vertical, 5)
                }
                GroupBox("カメラ入力") {
                    VStack(alignment: .leading, spacing: 8) {
                        if model.devices.isEmpty { Text("つながっているカメラがありません。") }
                        ForEach(model.devices, id: \.uniqueID) { device in
                            Toggle(device.localizedName, isOn: Binding(
                                get: { model.selection.contains(device.uniqueID) },
                                set: { enabled in
                                    if enabled { model.selection.insert(device.uniqueID) }
                                    else { model.selection.remove(device.uniqueID) }
                                }
                            )).disabled(model.selection.count >= 6 && !model.selection.contains(device.uniqueID))
                        }
                        HStack {
                            Button("再検出") { model.refresh() }
                            Button("選んだカメラを起動") { model.live(); openWindow(id: "program") }
                                .disabled(model.selection.isEmpty)
                            Button("4台のデモ") { model.install((0..<4).map(Camera.init(demo:))); openWindow(id: "program") }
                            Button("停止") { model.install([]) }.disabled(model.cameras.isEmpty)
                        }
                    }.frame(maxWidth: .infinity, alignment: .leading).padding(.vertical, 6)
                }
                GroupBox("会議映像") {
                    VStack(alignment: .leading, spacing: 8) {
                        Picker("表示", selection: $model.mode) { ForEach(RoomModel.Mode.allCases, id: \.self) { Text($0.rawValue).tag($0) } }
                            .pickerStyle(.segmented)
                        Toggle("自動切替にマイクの音量も使う", isOn: $model.useAudio)
                            .onChange(of: model.useAudio) { enabled in model.audioChanged(enabled) }
                        Toggle("顔と口の動きを確認する", isOn: $model.diagnostics)
                        if model.diagnostics {
                            Text("緑は検出中の顔、オレンジは口の動きがしきい値を超えた顔です。")
                                .font(.caption).foregroundStyle(.secondary)
                        }
                        if model.useAudio { Text(model.voice ? "音声あり" : "音声待ち").font(.caption).foregroundStyle(.secondary) }
                        ForEach(model.cameras) { CameraControls(camera: $0, model: model) }
                        if !model.info.isEmpty { Text(model.info).foregroundStyle(.secondary).textSelection(.enabled) }
                    }.padding(.vertical, 6)
                }
            }.padding(22)
        }.frame(minWidth: 560, minHeight: 450)
    }
}

struct Program: View {
    @ObservedObject var model: RoomModel
    var body: some View {
        GeometryReader { proxy in
            let height = min(proxy.size.height, proxy.size.width * 9 / 16)
            let width = height * 16 / 9
            ZStack {
                Color.black
                if model.cameras.isEmpty {
                    Text("カメラ入力を待っています").foregroundColor(Color(white: 0.78))
                } else if model.mode != .overview, let focus = model.focus,
                          let camera = model.cameras.first(where: { $0.id == focus.camera }) {
                    VStack(spacing: 3) {
                        HStack(spacing: 3) {
                            ForEach(model.cameras) { CameraImage(camera: $0, label: true) }
                        }.frame(height: height * 0.22)
                        CameraImage(camera: camera, faceID: focus.face)
                    }.frame(width: width, height: height)
                } else {
                    let feeds = model.cameras
                    let columns = feeds.count > 4 ? 3 : feeds.count > 1 ? 2 : 1
                    let rows = (feeds.count + columns - 1) / columns
                    VStack(spacing: 3) {
                        ForEach(0..<rows, id: \.self) { row in
                            HStack(spacing: 3) {
                                ForEach(Array(feeds.dropFirst(row * columns).prefix(columns))) {
                                    CameraImage(camera: $0, label: true)
                                }
                            }
                        }
                    }.frame(width: width, height: height)
                }
            }
        }.frame(minWidth: 640, minHeight: 360)
    }
}

@main
struct RoomLink: App {
    @StateObject private var model = RoomModel()
    var body: some Scene {
        WindowGroup("RoomLink 操作", id: "controls") { Controls(model: model) }
        Window("RoomLink 会議映像", id: "program") { Program(model: model) }
            .defaultSize(width: 960, height: 540)
    }
}
