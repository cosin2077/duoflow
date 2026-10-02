export function trajectoryViewerHtml(): string {
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'none'; img-src 'none'; frame-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none">
<title>Web Assist 执行轨迹</title><style>
:root{color-scheme:light dark;--bg:#f6f5f1;--fg:#252824;--muted:#667066;--line:#d7dcd2;--accent:#316447;--surface:#fffef9}*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.6 system-ui,-apple-system,sans-serif}main{max-width:1120px;margin:auto;padding:28px 20px}header{border-bottom:1px solid var(--line);padding-bottom:16px}h1{font-size:24px;margin:0}p{color:var(--muted)}.bar,nav,.metrics{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin:16px 0}label{display:flex;align-items:center;gap:8px}select,button,input,textarea{font:inherit;color:inherit;background:var(--surface);border:1px solid var(--line);border-radius:6px;padding:7px 9px}button{cursor:pointer}button:hover,[aria-selected=true]{border-color:var(--accent);color:var(--accent)}:focus-visible{outline:2px solid var(--accent);outline-offset:2px}nav button{border:0;border-bottom:2px solid transparent;background:none;border-radius:0}.metrics span{padding-right:12px;border-right:1px solid var(--line)}.scroll{overflow:auto}table{width:100%;border-collapse:collapse}th,td{text-align:left;vertical-align:top;padding:9px;border-bottom:1px solid var(--line)}th{color:var(--muted);font-weight:500}details{border-bottom:1px solid var(--line);padding:10px 0}summary{cursor:pointer;font-weight:600}pre{white-space:pre-wrap;overflow-wrap:anywhere;max-height:440px;overflow:auto;background:var(--surface);border:1px solid var(--line);border-radius:6px;padding:12px;font:12px/1.6 ui-monospace,monospace}textarea{display:block;width:100%;min-height:100px;margin:10px 0}.notice{padding:10px 0;color:var(--muted)}.error{color:#a53d2f}@media(prefers-color-scheme:dark){:root{--bg:#191e1a;--fg:#e1e7dd;--muted:#a4b1a1;--line:#3a473b;--accent:#96c5a0;--surface:#222b23}.error{color:#efaa97}}@media(max-width:600px){main{padding:18px 12px}.bar{align-items:stretch}.bar label{width:100%;display:block}.bar select{display:block;width:100%;margin-top:5px}th,td{padding:7px}}
</style></head><body><main>
<header><small>WEB ASSIST · OFFLINE</small><h1>执行轨迹分析</h1><p>选择导出包中的 report.json。此页面只在本机读取文件，不发送网络请求。</p></header>
<div class="bar"><label>导入报告 <input id="file" type="file" accept="application/json,.json"></label><label>当前运行 <select id="run"></select></label><label>对比基线 <select id="baseline"></select></label></div>
<nav aria-label="分析视图"><button data-tab="timeline" aria-selected="true">时间线</button><button data-tab="compare">运行对比</button><button data-tab="replay">记录回放</button><button data-tab="evaluate">断言评估</button></nav>
<div id="metrics" class="metrics"></div><div id="notice" class="notice" role="status">选择 report.json 开始查看。</div><section id="content"></section>
</main><script>
(() => {
  const notice=document.getElementById("notice"), content=document.getElementById("content"), metrics=document.getElementById("metrics"), current=document.getElementById("run"), baseline=document.getElementById("baseline");
  let report=null, tab="timeline";
  const node=(tag,text,parent)=>{const item=document.createElement(tag);if(text!==null&&text!==undefined)item.textContent=String(text);if(parent)parent.appendChild(item);return item;};
  const json=value=>JSON.stringify(value,null,2);
  const canonical=(value,depth=0)=>{if(depth>64)return '"[depth-limit]"';if(Array.isArray(value))return "["+value.map(item=>canonical(item,depth+1)).join(",")+"]";if(value&&typeof value==="object")return "{"+Object.keys(value).sort().map(key=>JSON.stringify(key)+":"+canonical(value[key],depth+1)).join(",")+"}";return JSON.stringify(value);};
  const detail=(title,value,parent)=>{const item=node("details",null,parent);node("summary",title,item);node("pre",json(value),item);};
  const selected=()=>report?.runs?.[Number(current.value)];
  const render=()=>{
    content.replaceChildren();metrics.replaceChildren();const run=selected();if(!run)return;
    for(const [label,value] of [["耗时 ms",run.metrics?.durationMs],["模型调用",run.metrics?.modelCalls],["模型累计 ms",run.metrics?.modelWorkMs],["输入 tokens",run.metrics?.inputTokens],["输出 tokens",run.metrics?.outputTokens],["工具调用",run.metrics?.toolCalls]]){const cell=node("span",label+" ",metrics);node("strong",value??"未知",cell);}
    notice.textContent="记录完整："+(run.recordingComplete?"是":"否，部分输入可能缺失")+" · 任务结果：未评估";notice.className="notice";
    if(tab==="timeline"){
      const scroll=node("div",null,content);scroll.className="scroll";const table=node("table",null,scroll),head=node("tr",null,node("thead",null,table));
      for(const name of ["调用","模型","状态","耗时 ms","输入 / 输出 tokens"])node("th",name,head);
      const body=node("tbody",null,table);
      for(const [index,call] of (run.calls||[]).entries()){
        const row=node("tr",null,body);for(const value of [index+1,call.model||"未知",call.status,call.durationMs??"未知",(call.response?.usage?.inputTokens??"未知")+" / "+(call.response?.usage?.outputTokens??"未知")])node("td",value,row);
        detail("模型请求",call.request,content);detail("模型响应",call.response,content);if(call.errors?.length)detail("调用错误",call.errors,content);
      }
      if(run.tools?.length)detail("工具调用与结果",run.tools,content);if(run.errors?.length)detail("错误汇总",run.errors,content);
    }else if(tab==="compare"){
      const other=report.runs[Number(baseline.value)];if(!other)return;const changes=[];
      const compare=(a,b,path,depth=0)=>{if(canonical(a)===canonical(b))return;if(changes.length>=500)return;if(depth>=64){changes.push({path,before:"[nested]",after:"[nested]"});return;}if(a&&b&&typeof a==="object"&&typeof b==="object"&&Array.isArray(a)===Array.isArray(b)){for(const key of new Set([...Object.keys(a),...Object.keys(b)])){compare(a[key],b[key],path+"."+key,depth+1);if(changes.length>=500)return;}}else changes.push({path,before:a??null,after:b??null});};
      compare(other.scriptVersion,run.scriptVersion,"scriptVersion");compare(other.calls,run.calls,"calls");compare(other.tools,run.tools,"tools");
      node("p",changes.length+" 项内容差异。按调用序号对齐；差异不直接代表质量变化。",content);detail("指标",{baseline:other.metrics,current:run.metrics},content);
      for(const change of changes.slice(0,500))detail(change.path,{before:change.before,after:change.after},content);if(changes.length>500)node("p","差异超过 500 项，已截断显示。",content);if(!changes.length)node("p","未发现输入、输出或工具调用差异。",content);
    }else if(tab==="evaluate"){
      node("p","评估只执行固定断言，不会调用模型、运行工具或修改网页。",content);const field=node("textarea",null,content);field.setAttribute("aria-label","评估断言 JSON");field.value="[]";
      node("small",'支持 contentIncludes、toolCalled、maxInputTokens、maxDurationMs、noErrors。示例：[{"type":"contentIncludes","value":"目标内容"}]',content);
      const button=node("button","运行评估",content),output=node("pre","",content);
      button.onclick=()=>{output.className="";try{const rules=JSON.parse(field.value);if(!Array.isArray(rules)||rules.length>100)throw new Error("断言必须是最多 100 项的数组");const text=(run.calls||[]).map(call=>call.response?.text||"").join("\\n");const checks=rules.map(rule=>{if(rule.type==="contentIncludes"){if(typeof rule.value!=="string"||rule.value.length>10000)throw new Error("contentIncludes.value 必须是 10000 字符以内的文本");return{rule,passed:text.includes(rule.value)};}if(rule.type==="toolCalled"){if(typeof rule.value!=="string"||rule.value.length>120)throw new Error("toolCalled.value 必须是 120 字符以内的工具名");return{rule,passed:(run.tools||[]).some(tool=>tool.name===rule.value)};}if(rule.type==="maxInputTokens"||rule.type==="maxDurationMs"){if(!Number.isFinite(rule.value)||rule.value<0||rule.value>1e12)throw new Error(rule.type+".value 必须是有限的非负数");const actual=rule.type==="maxInputTokens"?run.metrics?.inputTokens:run.durationMs;return{rule,passed:Number.isFinite(actual)&&actual<=rule.value};}if(rule.type==="noErrors")return{rule,passed:run.outcome==="completed"&&!(run.errors||[]).length&&run.recordingComplete===true};throw new Error("不支持的断言类型："+rule.type);});output.textContent=json({status:checks.length?checks.every(item=>item.passed)?"passed":"failed":"not_evaluated",checks});}catch(error){output.textContent=error instanceof Error?error.message:"评估失败";output.className="error";}};
    }else{
      node("p","只重建轨迹中已记录的请求、响应与工具结果；不会再次调用模型或执行工具。",content);
      const button=node("button","显示已记录结果",content),output=node("pre","",content);
      button.onclick=()=>{if(run.recordingComplete!==true||run.endedAt==null){output.textContent="记录不完整，不能完整回放。";return;}const missing=(run.calls||[]).find((call)=>!call.response||call.response.truncated);if(missing){output.textContent="模型调用 "+missing.ordinal+" 的响应缺失或截断。";return;}output.textContent=json({mode:"recorded-results-only",runId:run.runId,calls:run.calls,tools:run.tools,taskOutcome:"not_evaluated",externalEffectsExecuted:false});};
    }
  };
  const fill=()=>{current.replaceChildren();baseline.replaceChildren();for(const [index,run] of (report?.runs||[]).entries()){const label=(index+1)+". "+(run.scriptVersion||"版本未知")+" · "+(run.outcome||"未知");for(const select of [current,baseline]){const option=node("option",label,select);option.value=String(index);}}baseline.value=report?.runs?.length>1?"0":current.value;};
  document.getElementById("file").addEventListener("change",async event=>{const file=event.currentTarget.files?.[0];if(!file)return;try{if(file.size>256*1024*1024)throw new Error("报告文件超过 256 MiB");const value=JSON.parse(await file.text());if(value?.format!=="web-assist-trajectory-report"||value?.version!==1||!Array.isArray(value.runs)||!value.runs.every(run=>run&&typeof run.runId==="string"&&Array.isArray(run.calls)&&Array.isArray(run.tools)&&run.metrics&&typeof run.metrics==="object"))throw new Error("文件不是受支持的轨迹报告");report=value;fill();render();}catch(error){notice.textContent=error instanceof Error?error.message:"读取报告失败";notice.className="notice error";}});
  current.addEventListener("change",render);baseline.addEventListener("change",render);for(const button of document.querySelectorAll("[data-tab]"))button.addEventListener("click",()=>{tab=button.dataset.tab;for(const item of document.querySelectorAll("[data-tab]"))item.setAttribute("aria-selected",String(item===button));render();});
})();
</script></body></html>`;
}
