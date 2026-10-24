"""Reproducible local font subsets, public brand assets, voiceover, original score."""
import asyncio
import base64
import json
import math
from pathlib import Path
import re
import shutil
import subprocess
import sys
import wave

ROOT = Path(__file__).resolve().parents[1]
REPO = ROOT.parents[1]
PUBLIC = ROOT / 'public'

def command(args):
    return subprocess.check_output(args, text=True).strip()

def prepare_fonts():
    from fontTools import subset
    from fontTools.ttLib import TTFont
    target = PUBLIC / 'fonts'
    target.mkdir(parents=True, exist_ok=True)
    source_text = ''.join(p.read_text(encoding='utf-8') for p in ROOT.rglob('*.tsx') if 'node_modules' not in p.parts)
    source_text += ''.join(p.read_text(encoding='utf-8') for p in (ROOT / 'src').rglob('*.ts'))
    source_text += ''.join((REPO / 'apps/website/src' / f).read_text(encoding='utf-8') for f in ['home.ts','product-demo.ts','html.ts'])
    source_text += ''.join(chr(i) for i in range(32,127)) + '→↗✓✦·—，。！？：；（）「」“”'
    for weight, source in [('400','NotoSansCJK-Regular.ttc'),('700','NotoSansCJK-Bold.ttc')]:
        font = TTFont('/usr/share/fonts/opentype/noto/' + source, fontNumber=2)
        options = subset.Options()
        options.layout_features = ['*']
        processor = subset.Subsetter(options=options)
        processor.populate(text=source_text)
        processor.subset(font)
        style = 'Regular' if weight == '400' else 'Bold'
        for name_id, value in [(1,'Web Assist Chinese'),(2,style),(4,'Web Assist Chinese '+style),(6,'WebAssistChinese-'+style)]:
            for record in font['name'].names:
                if record.nameID == name_id:
                    record.string = value.encode(record.getEncoding())
        font.flavor = 'woff2'
        font.save(target / ('web-assist-zh-' + weight + '.woff2'))
    shutil.copy2(REPO / 'apps/website/public/fonts/inter-variable.woff2', target)
    shutil.copy2(REPO / 'apps/website/public/fonts/OFL-Inter.txt', target)
    # Keep the raster master intact; do not restore an obsolete favicon drawing.
    brand = (REPO / 'apps/extension/public/icons/web-assist-logo.png').read_bytes()
    (PUBLIC / 'web-assist-logo.png').write_bytes(brand)
    embedded = base64.b64encode(brand).decode('ascii')
    (PUBLIC / 'logo.svg').write_text(f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">\n  <title>Web Assist</title>\n  <image width="128" height="128" href="data:image/png;base64,{embedded}"/>\n</svg>\n', encoding='utf-8')
    print('Prepared local Chinese fonts and repository brand assets.')

async def prepare_voice():
    import edge_tts
    source = (ROOT / 'src/timeline.ts').read_text(encoding='utf-8')
    cues = [dict(id=m[0],from_frame=int(m[1]),slot=int(m[2]),text=m[3]) for m in re.findall(r'\{\s*id:\s*[\"\x27](\d+)[\"\x27],\s*from:\s*(\d+),\s*slot:\s*(\d+),\s*text:\s*[\"\x27]([^\"\x27]+)[\"\x27],?\s*\}', source)]
    if len(cues) != 9:
        raise RuntimeError('Expected nine narration cues; refusing to overwrite timing with incomplete data.')
    audio = PUBLIC / 'audio'
    audio.mkdir(parents=True, exist_ok=True)
    for cue in cues:
        path = audio / ('voice-' + cue['id'] + '.mp3')
        if not path.exists() or path.stat().st_size < 1000:
            await edge_tts.Communicate(cue['text'], 'zh-CN-YunxiNeural', rate='+4%').save(str(path))
        duration = float(command(['ffprobe','-v','error','-show_entries','format=duration','-of','default=nw=1:nk=1',str(path)]))
        cue['natural_seconds'] = duration
        cue['playback_rate'] = round(max(1, duration / ((cue['slot']-3)/30)), 5)
        cue['duration_frames'] = min(cue['slot'],math.ceil(duration / cue['playback_rate'] * 30))
        print('Voice',cue['id'],round(duration,2),'s', 'speed',cue['playback_rate'])
    (PUBLIC / 'voice-timing.json').write_text(json.dumps(cues,ensure_ascii=False,indent=2),encoding='utf-8')
    (ROOT / 'src/voice-data.json').write_text(json.dumps(cues,ensure_ascii=False,indent=2),encoding='utf-8')
    srt=[]
    def stamp(seconds):
        ms=round(seconds*1000); return f'{ms//3600000:02}:{ms//60000%60:02}:{ms//1000%60:02},{ms%1000:03}'
    for i,c in enumerate(cues):
        srt.extend([str(i+1),f"{stamp(c['from_frame']/30)} --> {stamp((c['from_frame']+c['duration_frames'])/30)}",c['text'],''])
    (PUBLIC / 'captions.zh-CN.srt').write_text('\n'.join(srt),encoding='utf-8')

def prepare_music():
    import numpy as np
    rate=48000; length=50; n=rate*length
    left=np.zeros(n,dtype=np.float64); right=np.zeros(n,dtype=np.float64)
    rng=np.random.default_rng(20261024)
    def add(at, sound, gain=1, pan=0):
        k=int(at*rate); a=max(0,k); b=min(n,k+len(sound))
        if b<=a:return
        sample=sound[a-k:b-k]*gain
        left[a:b]+=sample*math.sqrt((1-pan)/2);right[a:b]+=sample*math.sqrt((1+pan)/2)
    beat=0.5  # original 120 BPM: every major scene boundary is on the grid
    chords=[[146.832,220,293.665,369.994],[130.813,196,261.626,329.628],[164.814,246.942,329.628,391.995],[146.832,220,293.665,349.228]]
    for block,at in enumerate(np.arange(0,length,4)):
        t=np.arange(int(rate*4.6))/rate;env=np.minimum(t/0.65,1)*np.minimum((4.6-t)/1.2,1)
        sound=sum(np.sin(2*np.pi*f*t)+0.12*np.sin(2*np.pi*f*2*t) for f in chords[block%4])*env*0.026
        add(at,sound,1,-0.15 if block%2 else 0.15)
    for i,at in enumerate(np.arange(0,length,beat)):
        t=np.arange(int(rate*.33))/rate
        freq=46+70*np.exp(-t*25)
        kick=np.sin(2*np.pi*np.cumsum(freq)/rate)*np.exp(-t*17)
        level=.12 if 12<=at<44 else .065
        add(at,kick,level)
        if i%2:
            t=np.arange(int(rate*.11))/rate;noise=rng.standard_normal(len(t));snare=(noise-np.roll(noise,1))*np.exp(-t*48)
            add(at,snare,.013)
        t=np.arange(int(rate*.06))/rate;noise=rng.standard_normal(len(t));hat=(noise-np.roll(noise,1))*np.exp(-t*90)
        add(at+.25,hat,.006,(-1)**i*.5)
    fade=np.minimum(np.arange(n)/rate/1.4,1)*np.minimum((length-np.arange(n)/rate)/2.2,1)
    stereo=np.stack([left,right],axis=1)*fade[:,None]
    audio=PUBLIC/'audio';audio.mkdir(exist_ok=True)
    with wave.open(str(audio/'score.wav'),'wb') as out:
        out.setnchannels(2);out.setsampwidth(2);out.setframerate(rate);out.writeframes((np.clip(stereo,-.95,.95)*32767).astype('<i2').tobytes())
    # Short, non-tonal material sounds. Seeded noise makes exports deterministic.
    for name,duration in [('whoosh',.48),('click',.075),('land',.32)]:
        t=np.arange(int(rate*duration))/rate;noise=rng.standard_normal(len(t))
        if name=='whoosh':
            env=np.sin(np.pi*t/duration)**2
            sample=(noise+np.roll(noise,1)+np.roll(noise,2)+np.roll(noise,3))/4*env*.12
        elif name=='click':sample=(noise-np.roll(noise,1))*np.exp(-t*105)*.09
        else:sample=(.65*np.sin(2*np.pi*(65*t+40*t*t))+.12*noise)*np.exp(-t*20)*.25
        with wave.open(str(audio/(name+'.wav')),'wb') as out:
            out.setnchannels(1);out.setsampwidth(2);out.setframerate(rate);out.writeframes((np.clip(sample,-.95,.95)*32767).astype('<i2').tobytes())
    print('Prepared original 120 BPM score and deterministic material effects.')

if __name__=='__main__':
    mode=sys.argv[1] if len(sys.argv)>1 else 'all'
    PUBLIC.mkdir(exist_ok=True)
    if mode in ('all','fonts'):prepare_fonts()
    if mode in ('all','voice'):asyncio.run(prepare_voice())
    if mode in ('all','music'):prepare_music()
