#!/usr/bin/env python3
"""캐릭터 아이콘(icons/C###.png)을 가벼운 WebP(icons/webp/C###.webp)로 만듭니다.

앱은 WebP를 먼저 쓰고, 없으면 PNG를 씁니다. 그래서 새 아이콘은 PNG만 올려도 보이지만,
이 스크립트를 한 번 돌려 WebP까지 올리면 용량이 약 1/4로 줄어듭니다.

사용법:  python3 tools/make_webp_icons.py          (바뀐 것만 변환)
         python3 tools/make_webp_icons.py --all    (전부 다시 변환)
필요:    pip install pillow
"""
import glob
import os
import sys

from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "icons")
OUT = os.path.join(SRC, "webp")
QUALITY = 90


def main():
    force = "--all" in sys.argv
    os.makedirs(OUT, exist_ok=True)
    made = skipped = 0
    before = after = 0
    for path in sorted(glob.glob(os.path.join(SRC, "C[0-9][0-9][0-9].png"))):
        name = os.path.splitext(os.path.basename(path))[0]
        target = os.path.join(OUT, name + ".webp")
        if not force and os.path.exists(target) and os.path.getmtime(target) >= os.path.getmtime(path):
            skipped += 1
            continue
        image = Image.open(path).convert("RGBA")
        image.save(target, "WEBP", quality=QUALITY, method=6)
        made += 1
        before += os.path.getsize(path)
        after += os.path.getsize(target)
    print(f"변환 {made}개, 건너뜀 {skipped}개")
    if made:
        print(f"PNG {before / 1024:.0f}KB -> WebP {after / 1024:.0f}KB")


if __name__ == "__main__":
    main()
