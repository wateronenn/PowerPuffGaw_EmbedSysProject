"""Metric: packet delivery rate node -> gateway (UART with CRC + ACK/retry).

LightNode.ino prints every 300 ms:
    RAW TL=.. TR=.. BL=.. BR=.. | SEQ=1234 | ACK=1200 LOST=3
ACK = frames the gateway acknowledged, LOST = frames given up after 3 tries.
Delivery % = new ACK / (new ACK + new LOST), computed per window so we can report
mean / min / max across windows.

Either record live from the NODE's USB port (pip install pyserial):
    python3 packet_delivery.py --port /dev/cu.usbserial-10 --minutes 30 --window 60
or analyse a log copied from the Arduino Serial Monitor:
    python3 packet_delivery.py --file node_log.txt --window 60
"""
import argparse
import csv
import re
import statistics
import time
from pathlib import Path

LINE = re.compile(r"SEQ=(\d+) \| ACK=(\d+) LOST=(\d+)")


def lines_from_port(port, minutes, raw_out):
    import serial  # pyserial
    end = time.time() + minutes * 60
    with serial.Serial(port, 115200, timeout=1) as dev, open(raw_out, "w") as log:
        while time.time() < end:
            text = dev.readline().decode(errors="replace").strip()
            if text:
                stamp = time.time()
                log.write(f"{stamp:.3f} {text}\n")
                yield stamp, text


def lines_from_file(path):
    for n, text in enumerate(Path(path).read_text(errors="replace").splitlines()):
        parts = text.split(" ", 1)
        try:
            yield float(parts[0]), parts[1]
        except (ValueError, IndexError):
            yield n * 0.3, text  # plain Serial Monitor copy: lines are 300 ms apart


def main():
    ap = argparse.ArgumentParser()
    src = ap.add_mutually_exclusive_group(required=True)
    src.add_argument("--port")
    src.add_argument("--file")
    ap.add_argument("--minutes", type=float, default=10)
    ap.add_argument("--window", type=float, default=60, help="seconds per window")
    ap.add_argument("--out", default="packet_delivery.csv")
    args = ap.parse_args()

    source = (lines_from_port(args.port, args.minutes, "node_serial_raw.log")
              if args.port else lines_from_file(args.file))
    samples = []
    for stamp, text in source:
        m = LINE.search(text)
        if m:
            seq, ack, lost = map(int, m.groups())
            if samples and seq < samples[-1][1]:
                print(f"node reboot detected at t={stamp:.0f}; counters restart")
                samples.append(None)
            samples.append((stamp, seq, ack, lost))

    windows, start = [], None
    for s in samples + [None]:
        if s is None or (start and s[0] - start[0] >= args.window):
            if start and prev and prev is not start:
                ack, lost = prev[2] - start[2], prev[3] - start[3]
                if ack + lost:
                    windows.append({"window_start": round(start[0], 1), "seconds": round(prev[0] - start[0], 1),
                                    "acked": ack, "lost": lost, "delivery_pct": round(100 * ack / (ack + lost), 3)})
            start = s
        prev = s
        if start is None:
            start = s

    if not windows:
        raise SystemExit("No 'SEQ=.. | ACK=.. LOST=..' lines found. Is this the NODE's serial port/log?")
    with open(args.out, "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=windows[0].keys())
        w.writeheader()
        w.writerows(windows)
    acked = sum(w["acked"] for w in windows)
    lost = sum(w["lost"] for w in windows)
    pct = [w["delivery_pct"] for w in windows]
    print(f"windows={len(windows)}  frames={acked + lost}  acked={acked}  lost={lost}")
    print(f"delivery overall={100 * acked / (acked + lost):.3f}%  mean={statistics.mean(pct):.3f}%  "
          f"min={min(pct):.3f}%  max={max(pct):.3f}%")
    print(f"saved to {args.out}")


if __name__ == "__main__":
    main()
