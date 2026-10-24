"""Inspect delivered streams, extract a storyboard, and package editable sources."""
import json
from pathlib import Path
import re
import shutil
import subprocess
import zipfile

ROOT=Path(__file__).resolve().parents[1]
OUT=ROOT/'out'

def run(args):
    p=subprocess.run(args,capture_output=True,text=True,check=True)
    return p.stdout,p.stderr

results={}
picture_hashes={}
for name in ['web-assist-promo.mp4','web-assist-promo-no-music.mp4','web-assist-style-12s.mp4']:
    file=OUT/name
    raw,_=run(['ffprobe','-v','error','-count_frames','-show_streams','-show_format','-of','json',str(file)])
    info=json.loads(raw)
    video=next(x for x in info['streams'] if x['codec_type']=='video')
    audio=next(x for x in info['streams'] if x['codec_type']=='audio')
    expected=12 if '12s' in name else 50
    assert (video['width'],video['height'],video['r_frame_rate'],video['codec_name'])==(1920,1080,'30/1','h264'),name
    assert abs(float(info['format']['duration'])-expected)<.12,name
    assert int(video['nb_read_frames'])==expected*30,name
    assert audio['codec_name']=='aac',name
    _,levels=run(['ffmpeg','-hide_banner','-i',str(file),'-af','volumedetect','-vn','-sn','-f','null','-'])
    peak=float(re.search(r'max_volume:\s*([-\d.]+) dB',levels).group(1))
    assert peak<=-.5,(name,peak)
    _,blacks=run(['ffmpeg','-hide_banner','-i',str(file),'-vf','blackdetect=d=0.1:pix_th=0.02','-an','-f','null','-'])
    assert 'black_start:' not in blacks,name
    results[name]={'seconds':float(info['format']['duration']),'frames':int(video['nb_read_frames']),'dimensions':'1920×1080','fps':30,'video_codec':'h264','audio_codec':'aac','peak_dbfs':peak,'bytes':file.stat().st_size,'black_intervals':[]}
    if expected==50:
        digest,_=run(['ffmpeg','-v','error','-i',str(file),'-map','0:v:0','-c','copy','-f','hash','-hash','sha256','-'])
        picture_hashes[name]=digest.strip()
    (OUT/'qa'/(name+'.ffprobe.json')).write_text(raw)
assert len(set(picture_hashes.values()))==1,picture_hashes
results['picture_streams_identical']=True

frames=[45,277,595,875,1120,1245,1490]
selected=[45,118,225,277,345,410,540,595,695,840,875,1000,1120,1245,1378,1435,1490]
selector='select='+ '+'.join(f'eq(n\,{frame})' for frame in selected)
run(['ffmpeg','-hide_banner','-loglevel','error','-y','-i',str(OUT/'web-assist-promo.mp4'),'-vf',selector,'-vsync','0',str(OUT/'qa/selected-%02d.png')])
for index,frame in enumerate(selected,1):
    (OUT/'qa'/f'selected-{index:02}.png').replace(OUT/'qa'/f'frame-{frame:04}.png')
for i,frame in enumerate(frames):
    shutil.copy2(OUT/'qa'/f'frame-{frame:04}.png',OUT/'qa'/f'story-{i:02}.png')
run(['ffmpeg','-hide_banner','-loglevel','error','-y','-framerate','1','-i',str(OUT/'qa/story-%02d.png'),'-vf','scale=960:540,tile=2x4:padding=16:margin=16:color=0xf7f8fa','-frames:v','1','-q:v','2',str(OUT/'storyboard.jpg')])
shutil.copy2(OUT/'qa/frame-1490.png',OUT/'poster.png')
(OUT/'qa/verification.json').write_text(json.dumps(results,ensure_ascii=False,indent=2),encoding='utf-8')

html='''<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Web Assist 宣传片</title><style>body{margin:0;background:#f7f8fa;color:#1c1d1f;font:16px/1.6 system-ui,sans-serif}main{max-width:1100px;margin:48px auto;padding:0 24px}h1{font-size:36px;letter-spacing:-1px}video{width:100%;border-radius:16px;background:#fff;box-shadow:0 20px 70px #20304015}a{color:#316bfa;margin-right:24px}p{color:#707a8b}</style><main><h1>Web Assist · 你的下一步，就在浏览器里。</h1><video controls preload="metadata" poster="poster.png" src="web-assist-promo.mp4"></video><p>50 秒 · 1080p · 中文旁白、字幕与原创配乐 · 产品交互示意</p><nav><a download href="web-assist-promo.mp4">下载配乐版</a><a download href="web-assist-promo-no-music.mp4">下载无配乐版</a><a download href="web-assist-style-12s.mp4">12 秒样片</a><a download href="web-assist-editable-project.zip">可编辑工程</a><a href="storyboard.jpg">分镜预览</a></nav></main></html>'''
(OUT/'watch.html').write_text(html,encoding='utf-8')

archive=OUT/'web-assist-editable-project.zip'
with zipfile.ZipFile(archive,'w',zipfile.ZIP_DEFLATED,compresslevel=6) as z:
    for folder in ['src','scripts','public','licenses']:
        for item in (ROOT/folder).rglob('*'):
            if item.is_file() and '__pycache__' not in item.parts:
                z.write(item,'web-assist-promo/'+str(item.relative_to(ROOT)))
    for name in ['package.json','pnpm-lock.yaml','pnpm-workspace.yaml','tsconfig.json','remotion.config.ts','eslint.config.mjs','README.md','DESIGN.md','CREDITS.md','.gitignore','.prettierrc']:
        item=ROOT/name
        if item.exists():z.write(item,'web-assist-promo/'+name)
print(json.dumps({'verification':results,'project_archive_bytes':archive.stat().st_size},ensure_ascii=False,indent=2))
