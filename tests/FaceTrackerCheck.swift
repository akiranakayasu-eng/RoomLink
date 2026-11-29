import CoreGraphics
import Foundation

@main
struct FaceTrackerCheck {
    static func main() {
        func face(_ x: CGFloat, mouth: CGFloat?) -> Face {
            Face(box: CGRect(x: x, y: 0.35, width: 0.18, height: 0.22), aperture: mouth)
        }

        var tracker = FaceTracker()
        let first = tracker.update([face(0.14, mouth: 0.010), face(0.70, mouth: 0.012)], at: 1.00)
        let next = tracker.update([face(0.69, mouth: 0.012), face(0.22, mouth: 0.075)], at: 1.28)
        precondition(first[0].id == next[1].id && first[1].id == next[0].id,
                     "Face IDs should follow position even if detection order changes.")
        precondition(next[0].motion == 0 && next[1].motion > FaceTracker.motionThreshold,
                     "Only the face with a changing mouth aperture should score above the threshold.")
        precondition(next[1].cropBox.midX > first[0].box.midX && next[1].cropBox.midX < next[1].box.midX,
                     "The crop should follow with smoothing.")
        let unavailable = tracker.update([face(0.24, mouth: nil)], at: 1.55)
        precondition(unavailable[0].motion == 0, "Missing mouth landmarks should not count as motion.")
        let lost = tracker.update([], at: 1.85)
        precondition(lost.isEmpty, "Missing faces should clear the current detections.")
        let reacquired = tracker.update([face(0.24, mouth: 0.012)], at: 2.15)
        precondition(reacquired[0].id != next[1].id, "A reacquired face should have a fresh identity.")

        let lips = [CGPoint(x: 0.35, y: 0.33), CGPoint(x: 0.65, y: 0.33),
                    CGPoint(x: 0.5, y: 0.36), CGPoint(x: 0.5, y: 0.30)]
        let leftEye = CGPoint(x: 0.32, y: 0.72)
        let rightEye = CGPoint(x: 0.68, y: 0.72)
        let angle = CGFloat.pi / 8
        func rotate(_ point: CGPoint) -> CGPoint {
            CGPoint(x: point.x * cos(angle) - point.y * sin(angle),
                    y: point.x * sin(angle) + point.y * cos(angle))
        }
        let normal = FaceTracker.aperture(for: lips, leftEye: [leftEye], rightEye: [rightEye])
        let rolled = FaceTracker.aperture(for: lips.map(rotate), leftEye: [rotate(leftEye)], rightEye: [rotate(rightEye)])
        precondition(abs((normal ?? 0) - 0.06) < 0.0001 && abs((normal ?? 0) - (rolled ?? 0)) < 0.0001,
                     "Rolling the head should not change the aperture when the eyes are visible.")
        print("PASS: two-face association, crop following, isolated mouth motion, missing landmarks, head roll")
    }
}
