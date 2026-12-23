import type { NoticeInteraction } from './task-completion';

function EscapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!);
}

// Lucide SVG（ISC），沿用应用的线宽；通知离线显示，不依赖图标字体。
const NoticeIconPaths = {
  'circle-check': '<circle cx="12" cy="12" r="10"/><path d="m16 9-5.5 5.5L8 12"/>',
  'shield-check': '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/><path d="m9 12 2 2 4-4"/>',
  'circle-help': '<circle cx="12" cy="12" r="10"/><path d="M9 9.5a3 2.5 0 0 1 6 0c0 2-2 2-3 3.5"/><path d="M12 17h.01"/>',
  'x': '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  'chevron-up': '<path d="m18 15-6-6-6 6"/>',
  'chevron-down': '<path d="m6 9 6 6 6-6"/>',
  'triangle-alert': '<path d="M10.3 3.8a2 2 0 0 1 3.4 0l8 14a2 2 0 0 1-1.7 3H4a2 2 0 0 1-1.7-3z"/><path d="M12 9v4m0 4h.01"/>',
} as const;

function NoticeIcon(name: keyof typeof NoticeIconPaths): string {
  return `<svg class="notice-icon" data-icon="${name}" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${NoticeIconPaths[name]}</svg>`;
}

/** 通知页只获得当前提案的展示数据，交互归属和调用权限留在主进程。 */
export function TaskNotificationHtml(input: { title: string; nonce: string; interaction?: NoticeInteraction; soundData?: string; brandData?: string }): string {
  const nonce = EscapeHtml(input.nonce);
  const interaction = input.interaction;
  const model = JSON.stringify(interaction ?? null).replace(/</g, '\\u003c');
  const label = interaction?.kind === 'approval' ? '需要确认' : interaction?.kind === 'question' ? '需要回答' : '任务完成';
  const highRisk = interaction?.kind === 'approval' && interaction.risk === 'high';
  const glyph = NoticeIcon(interaction?.kind === 'approval'
    ? highRisk ? 'triangle-alert' : 'shield-check'
    : interaction?.kind === 'question' ? 'circle-help' : 'circle-check');
  return `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; img-src data:; font-src data:; media-src data:; base-uri 'none'; form-action 'none'">
<style nonce="${nonce}">
:root{color-scheme:light;--panel:#ffffff;--neutral:#f4f4f6;--hover:#ebecef;--text:#17171c;--text-2:#56575f;--text-3:#767780;--border:#ebecef;--input-rest-border:#dedee3;--input-focus-border:#9698a1;--brand-blue:#b9d4f8;--brand-blue-strong:#3f7ae0;--brand-green:#dbefbd;--action-hover:#292930;--danger:#b4413c;--notice-accent:var(--brand-blue)}
*{box-sizing:border-box;scrollbar-width:thin;scrollbar-color:var(--input-rest-border) transparent}
html,body{margin:0;background:transparent;color:var(--text);font:400 14px/1.5 "Noto Sans SC","Microsoft YaHei","Segoe UI",system-ui,sans-serif}
body{overflow:hidden}button,input{font:inherit;color:inherit}button{border:0;background:none;cursor:pointer}button:disabled{opacity:.45;cursor:default}
button:focus-visible{outline:2px solid var(--input-focus-border);outline-offset:2px}input:focus{outline:none;box-shadow:none}:focus-within{scrollbar-color:var(--text) transparent}::selection{background:var(--brand-blue);color:var(--text)}
.notice{display:flex;flex-direction:column;max-height:480px;padding:16px;border:1px solid var(--border);border-radius:24px;background:var(--panel);overflow:hidden}
.notice[data-kind="complete"]{--notice-accent:var(--brand-green)}header,.status,footer,.error{flex-shrink:0}
#details{min-height:0;max-height:240px;overflow-y:auto;overscroll-behavior:contain;margin-top:12px}#details:empty{display:none}
.notice-icon{display:block;flex:none;width:20px;height:20px}
header{display:flex;align-items:center;justify-content:space-between;gap:12px;height:28px;margin-bottom:14px}
.brand{display:inline-flex;align-items:center;gap:8px;padding:0;font-size:14px;font-weight:500}.brand img{width:20px;height:20px;object-fit:contain}.brand-fallback{display:grid;place-items:center;width:20px;height:20px;border-radius:8px;background:var(--brand-blue)}
.close,.stepper button{display:grid;place-items:center;flex:none;width:28px;height:28px;padding:0;border-radius:50%;color:var(--text-2)}
.close{width:36px;height:36px}
.close:hover,.stepper button:hover:not(:disabled){background:var(--hover);color:var(--text)}
.status{display:flex;align-items:flex-start;justify-content:space-between;gap:12px}
.status-icon{display:grid;place-items:center;flex:none;width:36px;height:36px;border-radius:16px;background:var(--notice-accent)}
.status-copy{flex:1;min-width:0}
.heading{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
h1{margin:0;font-size:18px;line-height:24px;font-weight:500}
.task-title{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere;max-width:100%;padding:0;margin:4px 0 0;text-align:left;color:var(--text-2);font-size:14px;line-height:21px}
.task-title:hover{color:var(--brand-blue-strong)}
.approval-panel,.questions{border-top:1px solid var(--border);padding-top:12px}
.summary{margin:0;white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.6;text-wrap:balance}
.risk{padding:2px 8px;border-radius:8px;background:var(--danger);color:white;font-size:12px;font-weight:500}
.status.high-risk .status-icon{background:#ffebe9;color:var(--danger)}
.url{font-size:12px;line-height:18px;color:var(--text-2);overflow-wrap:anywhere;margin-top:6px}
.question-text{margin:0 0 8px;font-size:15px;font-weight:500;line-height:24px;white-space:pre-wrap;overflow-wrap:anywhere}
.choices{display:grid;gap:8px}
.choice,.other{width:100%;min-width:0;min-height:32px;border-radius:16px;padding:4px 10px;text-align:left;color:var(--text-2);transition:background-color .16s ease,color .16s ease}
.choice{display:flex;align-items:center;gap:8px}
.choice:hover{background:var(--neutral);color:var(--text)}
.choice:focus-visible{outline-offset:-2px}
.dot{display:grid;place-items:center;flex:0 0 14px;height:14px;border:1px solid var(--text-3);border-radius:50%}
.choice[aria-checked=true],.other.selected{background:var(--text);color:var(--panel)}
.choice[aria-checked=true] .dot{border-color:currentColor}
.choice[aria-checked=true] .dot::after{content:"";width:6px;height:6px;border-radius:50%;background:currentColor}
.choice-label{min-width:0;overflow-wrap:anywhere}
.other{height:34px;border:1.5px solid var(--input-rest-border);background:var(--neutral)}
.other::placeholder{color:inherit;opacity:.8}
.other.selected{border-color:var(--text)}
.other:focus{border-color:var(--input-focus-border)}
footer{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-top:16px}
.stepper{display:flex;align-items:center;gap:4px;color:var(--text-2);font-size:13px;font-variant-numeric:tabular-nums}
.stepper:empty{display:none}
.stepper button:disabled{opacity:.35}
.stepper .notice-icon{width:15px;height:15px}
@media(prefers-reduced-motion:reduce){.choice,.other{transition:none}}
.actions{display:flex;gap:8px;margin-left:auto}.action{height:36px;padding:0 16px;border:1px solid var(--input-rest-border);border-radius:16px;background:var(--panel);font-size:14px;font-weight:500;white-space:nowrap}.action:hover:not(:disabled){background:var(--hover)}.action.primary{border-color:transparent;color:var(--panel);background:var(--text)}.action.primary:hover:not(:disabled){background:var(--action-hover)}
.error{margin:12px 0 0;color:var(--danger);font-size:12px;overflow-wrap:anywhere;max-height:60px;overflow-y:auto}[hidden]{display:none!important}
</style></head><body><main class="notice" id="notice" data-kind="${interaction?.kind ?? 'complete'}"><header><button class="brand" id="open" aria-label="在 Avery 中查看对话">${input.brandData ? `<img src="data:image/png;base64,${input.brandData}" alt="">` : '<span class="brand-fallback" aria-hidden="true">A</span>'}<span>Avery</span></button><button class="close" id="close" aria-label="关闭通知">${NoticeIcon('x')}</button></header>
<div class="status${highRisk ? ' high-risk' : ''}"><div class="status-copy"><div class="heading"><h1>${label}</h1>${highRisk ? '<span class="risk">高风险操作</span>' : ''}</div><button class="task-title" id="task" title="${EscapeHtml(input.title)}">${EscapeHtml(input.title)}</button></div><span class="status-icon" aria-hidden="true">${glyph}</span></div>
<div id="details"></div><p class="error" id="error" role="alert" hidden></p>
${interaction ? '<footer><div class="stepper" id="stepper"></div><div class="actions"><button class="action" id="cancel" data-answer>取消</button><button class="action primary" id="confirm" data-answer>确认</button></div></footer>' : ''}
</main>${input.soundData ? `<audio autoplay src="data:audio/wav;base64,${input.soundData}"></audio>` : ''}
<script nonce="${nonce}">
const model=${model};
const bridge=window.averyNotice;
const act=(name)=>bridge?.action(name);
document.getElementById('open').addEventListener('click',()=>act('open'));
document.getElementById('task').addEventListener('click',()=>act('open'));
document.getElementById('close').addEventListener('click',()=>act('dismiss'));
document.body.addEventListener('pointerenter',()=>act('pause'));
document.body.addEventListener('pointerleave',()=>act('resume'));
document.addEventListener('keydown',(event)=>{if(event.key==='Escape')act('dismiss')});
const details=document.getElementById('details');
const error=document.getElementById('error');
let busy=false,stale=false,index=0;
const answers=Object.create(null),others=Object.create(null);
const add=(tag,className,text,parent)=>{const node=document.createElement(tag);node.className=className;if(text!==undefined)node.textContent=text;parent.append(node);return node};
const valueOf=(q)=>answers[q.id]==='其他'?(others[q.id]||'').trim():answers[q.id];
const setBusy=(value)=>{busy=value;document.querySelectorAll('[data-answer],.other').forEach(node=>node.disabled=busy||stale);if(model?.kind==='question')updateContinue()};
const showError=(message)=>{error.textContent=message;error.hidden=false};
async function submit(payload){
 if(busy||stale)return;error.hidden=true;setBusy(true);
 try{const result=await bridge?.submit(payload);if(!result?.ok){stale=Boolean(result?.stale);showError(result?.message||'提交失败，请在 Avery 中查看对话。')}}
 catch{showError('提交失败，请重试或返回对话处理。')}
 finally{setBusy(false)}
}
function updateContinue(){const button=document.getElementById('confirm');if(button)button.disabled=busy||stale||!valueOf(model.questions[index]);const prev=document.getElementById('previous'),next=document.getElementById('next');if(prev)prev.disabled=busy||stale||index===0;if(next)next.disabled=busy||stale||index===model.questions.length-1||!valueOf(model.questions[index])}
function renderQuestion(){
 details.replaceChildren();details.scrollTop=0;
 const panel=add('section','questions',undefined,details);
 const question=model.questions[index];
 add('h2','question-text',question.question,panel);
 const list=add('div','choices',undefined,panel);
 list.setAttribute('role','radiogroup');list.setAttribute('aria-label',question.question);
 const options=question.options.length?question.options:['其他'];
 const controls=[];
 function select(option){
  answers[question.id]=option;
  error.hidden=true;
  controls.forEach((control,i)=>{
   const checked=options[i]===option;
   if(control.tagName==='INPUT')control.classList.toggle('selected',checked&&Boolean(control.value.trim()));
   else control.setAttribute('aria-checked',String(checked));
  });
  updateContinue();
 }
 options.forEach((option,i)=>{
  if(option==='其他'){
   const input=add('input','other',undefined,list);
   input.maxLength=20000;input.placeholder='其他';input.setAttribute('aria-label','其他答案');
   input.value=others[question.id]||'';
   input.addEventListener('focus',()=>{if(input.value.trim()&&!busy&&!stale)select(option)});
   input.addEventListener('input',()=>{others[question.id]=input.value;select(option)});
   controls.push(input);
   return;
  }
  const button=add('button','choice',undefined,list);
  button.type='button';button.dataset.answer='';button.setAttribute('role','radio');
  add('span','dot',undefined,button).setAttribute('aria-hidden','true');
  add('span','choice-label',option,button);
  button.addEventListener('click',()=>select(option));
  button.addEventListener('keydown',(event)=>{
   if(!['ArrowDown','ArrowUp'].includes(event.key))return;
   event.preventDefault();
   const next=(i+(event.key==='ArrowDown'?1:-1)+options.length)%options.length;
   select(options[next]);controls[next].focus();
  });
  controls.push(button);
 });
 const stepper=document.getElementById('stepper');stepper.replaceChildren();
 const previous=add('button','',undefined,stepper);previous.innerHTML=${JSON.stringify(NoticeIcon('chevron-up'))};previous.id='previous';previous.dataset.answer='';previous.setAttribute('aria-label','上一题');previous.disabled=index===0;previous.addEventListener('click',()=>{index--;renderQuestion()});
 add('span','',String(index+1)+'/'+model.questions.length,stepper);
 const next=add('button','',undefined,stepper);next.innerHTML=${JSON.stringify(NoticeIcon('chevron-down'))};next.id='next';next.dataset.answer='';next.setAttribute('aria-label','下一题');next.disabled=index===model.questions.length-1||!valueOf(question);next.addEventListener('click',()=>{index++;renderQuestion()});
 document.getElementById('confirm').textContent=index===model.questions.length-1?'确认':'继续';
 select(answers[question.id]);
}
if(model?.kind==='approval'){
 const panel=add('section','approval-panel',undefined,details);
 add('p','summary',model.summary,panel);
 if(model.url)add('div','url',model.url,panel);
 document.getElementById('cancel').addEventListener('click',()=>submit({action:'cancel'}));
 document.getElementById('confirm').addEventListener('click',()=>submit({action:'confirm'}));
}else if(model?.kind==='question'){
 model.questions.forEach(q=>answers[q.id]=q.options[0]||'其他');renderQuestion();
 document.getElementById('cancel').addEventListener('click',()=>submit({action:'cancel'}));
 document.getElementById('confirm').addEventListener('click',()=>{
  if(!valueOf(model.questions[index]))return;
  if(index<model.questions.length-1){index++;renderQuestion();return}
  const missing=model.questions.findIndex(q=>!valueOf(q));if(missing>=0){index=missing;renderQuestion();showError('请回答全部问题');return}
  submit({action:'answer',answers:Object.fromEntries(model.questions.map(q=>[q.id,valueOf(q)]))});
 });
}
const resize=()=>bridge?.resize(Math.ceil(document.getElementById('notice').getBoundingClientRect().height));
new ResizeObserver(resize).observe(document.getElementById('notice'));document.fonts.ready.then(resize);resize();
</script></body></html>`;
}
