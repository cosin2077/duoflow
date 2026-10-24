from pathlib import Path
import shutil

root=Path(__file__).resolve().parents[1]
target=root/'licenses'
target.mkdir(exist_ok=True)
shutil.copy2('/tmp/web-assist-shotcraft-reference/LICENSE',target/'video-shotcraft-Apache-2.0.txt')
shutil.copy2('/usr/share/doc/fonts-noto-cjk/copyright',target/'Noto-OFL.txt')
print('Saved reference and font licenses.')
