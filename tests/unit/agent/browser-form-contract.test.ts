import Ajv from 'ajv';
import {describe,expect,it,vi} from 'vitest';
import {BrowserFormSourceFieldValues} from '../../../packages/agent-sdk/src/browser-form';
import {CreateToolsModule} from '../../../packages/agent-modules-defaults/src/tools';
import {FormFieldAliases} from '../../../apps/backend/src/modules/browser/domain/form-catalog';
import {FormFields} from '../../../apps/backend/src/modules/browser/application/browser-form-service';
import {BrowserFormReviewService} from '../../../apps/backend/src/modules/browser/application/browser-form-review';

const tools=CreateToolsModule({getConfig:vi.fn(async()=>null),saveConfig:vi.fn(),getStoredSettings:vi.fn(async()=>({}))} as never);
const definition=tools.GetToolDefinitions('application').find(tool=>tool.definition.function.name==='BrowserFillForm')!.definition.function;
const validate=new Ajv({strict:false,allErrors:true}).compile(definition.parameters);
const extraction=(field:string)=>({mode:'execute',continuationId:'form-ab1',selections:[{fieldId:'f1',sourceId:'d1',quote:'字段：测试值',value:'测试值',field}]});

describe('填表来源提取协议',()=>{
  it('工具允许的规范字段与后端目录完整一致，不再维护两份失配的枚举',()=>{
    const fields=FormFieldAliases.map(([key])=>key);
    expect([...new Set(fields)].sort()).toEqual([...BrowserFormSourceFieldValues].sort());
    for(const field of fields)expect(validate(extraction(field)),field).toBe(true);
    expect(validate(extraction('inventedField'))).toBe(false);
  });
  it('工具接受 GPA 提取后，后端仍核对精确原文，禁止伪造来源值',()=>{
    const url='https://example.test/form',fields=FormFields({gpa:{role:'textbox',name:'个人成绩',section:'教育经历',nodeIdentity:'doc:1',currentValue:'',valueLength:0}});
    const review=new BrowserFormReviewService();
    const plan=review.Plan(fields,{profiles:[{id:'edu',category:'education',title:'教育资料',content:'[教育经历]\nGPA：3.2'}]},0,url) as {continuationId:string;sources:Array<{sourceId:string}>};
    const selection={fieldId:'f1',sourceId:plan.sources[0]!.sourceId,quote:'GPA：3.2',value:'3.2',field:'gpa'};
    const input={mode:'execute',continuationId:plan.continuationId,selections:[selection]};
    expect(validate(input)).toBe(true);
    expect(()=>review.Compile(plan.continuationId,[{...selection,value:'4.0'}],fields,1,url,1)).toThrow('exact quote');
    const compiled=review.Compile(plan.continuationId,[selection],fields,2,url,1);
    expect(compiled.operations).toHaveLength(1);
    expect(compiled.operations[0]).toMatchObject({key:'gpa',value:'3.2',concept:'education.gpa',sourceTitle:'教育资料'});
  });
});
