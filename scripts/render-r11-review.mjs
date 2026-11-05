import { readdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const directory = resolve("docs/reviews/r11-sidepanel-polish");
const entries = await readdir(directory, { withFileTypes: true });
const rounds = entries
  .filter((entry) => entry.isDirectory() && /^(baseline|round-\d+|final)$/u.test(entry.name))
  .map((entry) => entry.name)
  .sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
const pages = [
  "A-chat-empty",
  "B-chat-running",
  "C-settings",
  "D-tasks",
  "E-page-source",
  "F-more-menu",
  "F2-history",
  "G-dark-360",
];
const metrics = {};
for (const round of rounds) {
  metrics[round] = {};
  for (const page of pages) {
    try {
      metrics[round][page] = JSON.parse(
        await readFile(resolve(directory, round, page, "metrics.json"), "utf8"),
      );
    } catch {
      /* Interrupted rounds can be inspected without implying full coverage. */
    }
  }
}
const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>R11 视觉对照</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f7f7f8;color:#18181b;font:14px/1.6 system-ui,sans-serif}header{position:sticky;top:0;z-index:1;display:flex;flex-wrap:wrap;align-items:center;gap:16px;padding:16px 24px;background:#fff;border-bottom:1px solid #ececef}h1{margin:0;font-size:18px}select,input{font:inherit;accent-color:#4f46e5}select{padding:4px 8px;border:1px solid #ddd;border-radius:6px;background:white}label{display:flex;align-items:center;gap:8px}main{padding:24px}.columns{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:24px}.frame{margin:0;min-width:0}.frame figcaption{margin-bottom:8px;color:#52525b}.frame img{display:block;width:100%;max-width:400px;height:auto;outline:1px solid #ececef;background:white}.overlay{position:relative;width:100%;max-width:400px}.overlay img+img{position:absolute;inset:0;opacity:var(--mix,.5)}p{color:#52525b}#metric{font-variant-numeric:tabular-nums}a{color:#4f46e5}@media(max-width:800px){.columns{grid-template-columns:repeat(2,minmax(0,1fr))}.frame:last-child{grid-column:1/-1}}
</style><header><h1>R11 视觉对照</h1><label>轮次 <select id="round"></select></label><label>页面 <select id="page"></select></label><label>实拍叠加 <input id="mix" aria-label="实拍叠加比例" type="range" min="0" max="100" value="50"></label><span id="metric"></span></header>
<main><p>真实扩展构建的隔离测试 profile；fixture 数据。差异比例用于观察，不代表验收通过。左右分别是设计稿与实拍，第三列可滑动叠加；<a id="diff" href="#">打开像素差分</a>。</p><div class="columns"><figure class="frame"><figcaption>设计稿</figcaption><img id="design" alt="设计稿"></figure><figure class="frame"><figcaption>实拍</figcaption><img id="real" alt="真实扩展页面"></figure><figure class="frame"><figcaption>设计与实拍叠加</figcaption><div class="overlay" id="overlay"><img id="under" alt="设计底图"><img id="over" alt="实拍叠加图"></div></figure></div></main>
<script>
const metrics=${JSON.stringify(metrics)},pages=${JSON.stringify(pages)};
const round=document.querySelector('#round'),page=document.querySelector('#page');
for(const value of Object.keys(metrics))round.add(new Option(value,value));
for(const value of pages)page.add(new Option(value,value));
round.value=metrics.final?'final':Object.keys(metrics).at(-1);
function render(){const base=round.value+'/'+page.value+'/';const data=metrics[round.value][page.value];document.querySelector('#metric').textContent=data?('差异像素 '+(data.ratio*100).toFixed(2)+'%'):'本轮未完成';for(const [id,file] of [['design','design'],['real','real'],['under','design'],['over','real']])document.querySelector('#'+id).src=base+file+'.png';document.querySelector('#diff').href=base+'diff.png';}
round.onchange=page.onchange=render;document.querySelector('#mix').oninput=event=>document.querySelector('#overlay').style.setProperty('--mix',event.target.value/100);render();
</script></html>`;
await writeFile(resolve(directory, "index.html"), html);
console.log(`R11 gallery: ${rounds.length} rounds, ${pages.length} pages`);
