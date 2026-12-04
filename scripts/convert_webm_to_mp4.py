import cv2
import os
import sys

src = r"project-demo\raw\page@8ed086d0fb8e642d3c46084c4f1ec848.webm"
dst = r"project-demo\final_demo.mp4"

cap = cv2.VideoCapture(src)
if not cap.isOpened():
    print("ERROR: Could not open source webm:", src)
    sys.exit(1)

src_fps = cap.get(cv2.CAP_PROP_FPS) or 25.0
w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
total_src = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
dst_fps = 30.0

print(f"Source: {w}x{h} @ {src_fps} FPS ({total_src} frames)")

fourcc = cv2.VideoWriter_fourcc(*"mp4v")
writer = cv2.VideoWriter(dst, fourcc, dst_fps, (1920, 1080))
if not writer.isOpened():
    print("ERROR: Could not open VideoWriter for", dst)
    sys.exit(1)

# Resample 25 FPS -> 30 FPS preserving exact playback duration
src_idx = 0
dst_idx = 0
ok, frame = cap.read()
if not ok:
    print("ERROR: Empty video")
    sys.exit(1)

if frame.shape[1] != 1920 or frame.shape[0] != 1080:
    frame = cv2.resize(frame, (1920, 1080))

while ok:
    target_src_idx = int((dst_idx / dst_fps) * src_fps)
    while src_idx < target_src_idx:
        ok2, next_frame = cap.read()
        if not ok2:
            ok = False
            break
        src_idx += 1
        frame = next_frame
        if frame.shape[1] != 1920 or frame.shape[0] != 1080:
            frame = cv2.resize(frame, (1920, 1080))
    if not ok:
        break
    writer.write(frame)
    dst_idx += 1

cap.release()
writer.release()

# Verify output
vcap = cv2.VideoCapture(dst)
print(
    f"Output: {dst} | Opened: {vcap.isOpened()} | "
    f"{int(vcap.get(cv2.CAP_PROP_FRAME_WIDTH))}x{int(vcap.get(cv2.CAP_PROP_FRAME_HEIGHT))} @ "
    f"{vcap.get(cv2.CAP_PROP_FPS)} FPS | Frames: {int(vcap.get(cv2.CAP_PROP_FRAME_COUNT))} | "
    f"Size: {os.path.getsize(dst) / (1024*1024):.2f} MB"
)
vcap.release()

