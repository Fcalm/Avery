import type {FormStructureRequest} from '../domain/form-model';

export const FormStructurePrefix='__avery_add_record__:';
const sections={education:{key:'education',title:'教育经历'},work:{key:'career',title:'工作经历'},project:{key:'project',title:'项目经历'},language:{key:'language',title:'语言能力'}};

/** 固定 ATSX 结构协议，不接受页面提供的脚本、选择器或跳转链接。仅为原生点击补齐临时名称。 */
export function FormStructureObservationExpression(request:FormStructureRequest,prepare:boolean):string {
  const config=sections[request.section];
  return `(() => {
    if(window.__averyFormIdentities?.prefix!==${JSON.stringify(request.documentIdentity)})return {stale:true};
    const forms=document.querySelectorAll('form.atsx-form');
    if(forms.length!==1)return {supported:false};
    const roots=forms[0].querySelectorAll('.resumeEditForm-${config.key}.createFormSection-repeatable');
    if(roots.length!==1)return {supported:false};
    const root=roots[0],title=root.querySelector('.createFormSection-title');
    if(title?.textContent.trim()!==${JSON.stringify(config.title)})return {supported:false};
    const count=root.querySelectorAll('.resumeEditForm-item.resumeEditForm-${config.key}').length;
    if(count>=${request.targetRecordCount})return {supported:true,count,ready:false};
    const buttons=[...root.querySelectorAll('.createFormSection-addBtn,.formOperate-addBtn')].filter(e=>{
      const r=e.getBoundingClientRect(),s=getComputedStyle(e);
      return e.textContent.trim()==='添加'&&r.width>0&&r.height>0&&s.display!=='none'&&s.visibility!=='hidden'
        &&!e.closest('a,[aria-disabled="true"]')&&!e.disabled&&!(e.tagName==='BUTTON'&&e.type==='submit');
    });
    if(buttons.length!==1)return {supported:true,count,ready:false,reason:'add_control_ambiguous'};
    const marker=${JSON.stringify(FormStructurePrefix+request.section+':')}+count;
    if(${prepare}) {
      const button=buttons[0];
      for(const attr of ['role','aria-label']) {
        button.setAttribute('data-avery-structure-had-'+attr,button.hasAttribute(attr)?'1':'0');
        button.setAttribute('data-avery-structure-'+attr,button.getAttribute(attr)||'');
      }
      button.setAttribute('data-avery-structure-control','1');button.setAttribute('role','button');button.setAttribute('aria-label',marker);
    }
    return {supported:true,count,ready:true,marker};
  })()`;
}

export const FormStructureCleanupExpression=`(() => {
  for(const element of document.querySelectorAll('[data-avery-structure-control]')) {
    for(const attr of ['role','aria-label']) {
      if(element.getAttribute('data-avery-structure-had-'+attr)==='1')element.setAttribute(attr,element.getAttribute('data-avery-structure-'+attr)||'');
      else element.removeAttribute(attr);
      element.removeAttribute('data-avery-structure-had-'+attr);element.removeAttribute('data-avery-structure-'+attr);
    }
    element.removeAttribute('data-avery-structure-control');
  }
  return {cleaned:true};
})()`;
