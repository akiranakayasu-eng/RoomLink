import CoreGraphics
import Foundation

struct Face: Identifiable {
    var id = UUID()
    let box: CGRect
    let aperture: CGFloat?
    var motion: CGFloat = 0
    var cropBox: CGRect

    init(box: CGRect, aperture: CGFloat?) {
        self.box = box
        self.aperture = aperture
        self.cropBox = box
    }
}

struct FaceTracker {
    static let motionThreshold: CGFloat = 0.009
    private var previous: [Face] = []
    private var lastUpdate: TimeInterval?

    mutating func update(_ observations: [Face], at time: TimeInterval) -> [Face] {
        let canMatch = lastUpdate.map { time - $0 < 0.85 } ?? false
        var unmatched = canMatch ? previous : []
        var updated: [Face] = []
        for var face in observations {
            let options = unmatched.indices.map { index in
                let other = unmatched[index].box
                return (index: index, distance: hypot(face.box.midX - other.midX, face.box.midY - other.midY))
            }
            if let match = options.min(by: { $0.distance < $1.distance }),
               match.distance < max(0.10, face.box.width * 0.64) {
                let prior = unmatched.remove(at: match.index)
                face.id = prior.id
                if let aperture = face.aperture, let previousAperture = prior.aperture {
                    let change = abs(aperture - previousAperture)
                    face.motion = prior.motion * 0.63 + min(change, 0.2) * 0.37
                }
                let previousBox = prior.cropBox
                let currentBox = face.box
                face.cropBox = CGRect(
                    x: previousBox.minX * 0.36 + currentBox.minX * 0.64,
                    y: previousBox.minY * 0.36 + currentBox.minY * 0.64,
                    width: previousBox.width * 0.36 + currentBox.width * 0.64,
                    height: previousBox.height * 0.36 + currentBox.height * 0.64
                )
            }
            updated.append(face)
        }
        previous = updated
        lastUpdate = time
        return updated
    }

    static func aperture(for lips: [CGPoint], leftEye: [CGPoint], rightEye: [CGPoint]) -> CGFloat? {
        guard !lips.isEmpty else { return nil }
        func center(_ points: [CGPoint]) -> CGPoint? {
            guard !points.isEmpty else { return nil }
            let sum = points.reduce(CGPoint.zero) { CGPoint(x: $0.x + $1.x, y: $0.y + $1.y) }
            return CGPoint(x: sum.x / CGFloat(points.count), y: sum.y / CGFloat(points.count))
        }
        var normal = CGPoint(x: 0, y: 1)
        if let left = center(leftEye), let right = center(rightEye) {
            let dx = right.x - left.x
            let dy = right.y - left.y
            let length = hypot(dx, dy)
            if length > 0.01 { normal = CGPoint(x: -dy / length, y: dx / length) }
        }
        let projected = lips.map { $0.x * normal.x + $0.y * normal.y }
        return (projected.max() ?? 0) - (projected.min() ?? 0)
    }
}
