import { describe, expect, it, vi } from 'vitest';
import { BuildFormFacts, CreateFormFillPlan, FormFields } from '../../../apps/backend/src/modules/browser/application/browser-form-service';
import { FormValuesMatch, SalaryValueForForm } from '../../../apps/backend/src/modules/browser/domain/form-values';
import { BrowserFormReviewService } from '../../../apps/backend/src/modules/browser/application/browser-form-review';
import { ParsePhoenixSelectRequest,PhoenixConstantOptionsWaitExpression } from '../../../apps/backend/src/modules/browser/adapters/browser-phoenix-select';
import { DynamicOptionMatch } from '../../../apps/backend/src/modules/browser/adapters/browser-select-options';
import { ParseDateTarget } from '../../../apps/backend/src/modules/browser/adapters/browser-date-controls';
import { OperationValueMatches, FindOperationField } from '../../../apps/backend/src/modules/browser/domain/form-verification';
import { ParseFormSelectionProof } from '../../../apps/backend/src/modules/browser/domain/form-selection-proof';

describe('牛客同源表单字段回归', () => {
  it('常量字典加载遮罩未消失时返回加载状态，不能把旧候选当成可用数据',async()=>{
    vi.useFakeTimers();
    try {
      const trigger={isConnected:true},node={textContent:'汉族',getBoundingClientRect:()=>({width:100,height:30})};
      const root={...node,querySelectorAll:()=>[node]};
      const evaluate=new Function('document','window','getComputedStyle','MutationObserver',`return ${PhoenixConstantOptionsWaitExpression('doc:1','汉族',120)}`);
      const flight=evaluate({body:{},querySelectorAll:(selector:string)=>selector==='.phoenix-select'?[trigger]:[root]},
        {__averyFormIdentities:{nodes:new Map([[trigger,'doc:1']])}},()=>({display:'block',visibility:'visible'}),class {observe(){}disconnect(){}});
      await vi.advanceTimersByTimeAsync(160);
      expect(await flight).toEqual({ready:false,reason:'constant_options_loading'});
    }finally{vi.useRealTimers();}
  });
  it('在校职务具有独立教育语义，不能借用工作职位',()=>{
    const field=FormFields({role:{role:'textbox',name:'在校职务',section:'教育经历'}});
    expect(field[0]?.semantic.concept).toBe('education.role');
    expect(CreateFormFillPlan(field,{profiles:[{id:'work',category:'work',content:'[工作经历]\n职位：研发工程师'}]}).operations).toHaveLength(0);
  });
  it('常量面板尚未挂载时等待真实选项，等待本身不写值、不选择候选',async()=>{
    vi.useFakeTimers();
    try {
      const trigger={isConnected:true},option={textContent:'汉族',getBoundingClientRect:()=>({width:100,height:30})};
      const root={...option,querySelectorAll:(selector:string)=>selector.includes('loading-mask')?[]:[option]};let mounted=false,observe:()=>void=()=>{};
      const document={body:{},querySelectorAll:(selector:string)=>selector==='.phoenix-select'?[trigger]:mounted?[root]:[]};
      const Observer=class {constructor(callback:()=>void){observe=callback;} observe(){} disconnect(){}};
      const evaluate=new Function('document','window','getComputedStyle','MutationObserver',`return ${PhoenixConstantOptionsWaitExpression('doc:1','汉族',3000)}`);
      let complete=false;
      const result=evaluate(document,{__averyFormIdentities:{nodes:new Map([[trigger,'doc:1']])}},()=>({display:'block',visibility:'visible'}),Observer).then((value:unknown)=>{complete=true;return value;});
      await vi.advanceTimersByTimeAsync(200);expect(complete).toBe(false);
      mounted=true;observe();expect(await result).toEqual({ready:true});
    } finally {vi.useRealTimers();}
  });
  it('Moka 空来源意向城市按参照省略红色，仍计入未解决且不是已填写', () => {
    const field=FormFields({city:{role:'combobox',name:'意向工作城市',adapter:'moka',nodeIdentity:'doc:city',currentValue:'',filledState:false}})[0]!;
    const service=new BrowserFormReviewService(),review=service.HighlightReview([field],'https://example.com');
    expect(review.referenceSkipped.map(f=>f.nodeIdentity)).toEqual(['doc:city']);
    expect(review.verified).toHaveLength(0);expect(review.pending).toHaveLength(0);
    const other={...field,interaction:{...field.interaction,adapter:'feishu' as const}};
    expect(service.HighlightReview([other],'https://example.com').referenceSkipped).toHaveLength(0);
  });
  it('一条语言记录不能混用两种语言的掌握程度', () => {
    const fields=FormFields({name:{role:'combobox',name:'语言',section:'语言能力',recordIndex:0},level:{role:'combobox',name:'精通程度',section:'语言能力',recordIndex:0}});
    const service=new BrowserFormReviewService();
    const plan=service.Plan(fields,{profiles:[{id:'en',category:'skill_certificate',content:'[语言能力]\n外语语种：英语\n掌握程度：熟练'},{id:'ja',category:'skill_certificate',content:'[语言能力]\n外语语种：日语\n掌握程度：一般'}]},0,'https://example.com') as {continuationId:string;facts:Array<{factId:string;recordIndex:number;field:string}>};
    const name=plan.facts.find(f=>f.field==='languageName'&&f.recordIndex===0)!;
    const level=plan.facts.find(f=>f.field==='languageProficiency'&&f.recordIndex===1)!;
    expect(()=>service.Compile(plan.continuationId,[{fieldId:'f1',factId:name.factId},{fieldId:'f2',factId:level.factId}],fields,1,'https://example.com',1)).toThrow('same source record');
  });
  it('原有姓名与来源一致时仅核验，未核实的默认值仍保持未完成', () => {
    const fields=FormFields({name:{role:'textbox',name:'姓名',currentValue:'张三',valueLength:2,nodeIdentity:'doc:name'},email:{role:'textbox',name:'邮箱',currentValue:'default@example.com',valueLength:19,nodeIdentity:'doc:email'}});
    const service=new BrowserFormReviewService();
    const plan=service.Plan(fields,{profiles:[{id:'p',category:'application',content:'[个人信息]\n姓名：张三\n邮箱：source@example.com'}]},0,'https://example.com') as {continuationId:string;fields:Array<{fieldId:string;suggestedFactId?:string}>};
    expect(plan.fields.map(f=>!!f.suggestedFactId)).toEqual([true,false]);
    const compiled=service.Compile(plan.continuationId,[{fieldId:'f1',factId:plan.fields[0]!.suggestedFactId}],fields,1,'https://example.com',1);
    expect(compiled.operations).toHaveLength(0);
    expect(compiled.verifiedOperations).toHaveLength(1);
    service.RecordExecution(compiled,'https://example.com',[]);
    expect(service.HighlightReview(fields,'https://example.com').verified.map(f=>f.nodeIdentity)).toEqual(['doc:name']);
  });
  it('多行项目正文保留全文，嵌入标签和标题不会截断或制造其他记录事实', () => {
    const content='[项目经历]\n项目名称：项目甲\n职位：研发\n项目内容：第一段\n  ## 工作经历\n  职位：正文中的旧称\n  第二段\n项目链接：https://example.com';
    const facts=BuildFormFacts({profiles:[{id:'p',category:'project',content}]}).facts;
    expect(facts.map(f=>f.key)).toEqual(['projectName','projectRole','projectDescription','projectUrl']);
    expect(facts.find(f=>f.key==='projectDescription')?.value).toBe('第一段\n## 工作经历\n职位：正文中的旧称\n第二段');
    expect(facts.find(f=>f.key==='projectRole')?.value).toBe('研发');
  });
  it('提取统计保留复合控件真实单元，附件不计入且重复身份去重', () => {
    const encoded=(label:string,ids:string[])=>'__avery_field__'+Buffer.from(JSON.stringify({l:label,s:'education',t:'moka',cu:ids})).toString('base64url');
    const fields=FormFields({date:{role:'combobox',name:encoded('毕业时间',['doc:y','doc:m'])},phone:{role:'textbox',name:encoded('手机号码',['doc:country','doc:phone'])},unknown:{role:'textbox',name:'推荐码',nodeIdentity:'doc:code'},file:{tag:'input',type:'file',name:'附件简历'}});
    const plan=new BrowserFormReviewService().Plan(fields,{profiles:[]},0,'https://example.com');
    expect(plan.extraction).toEqual({businessFieldCount:3,identifiedFieldCount:5,matchedFieldCount:4});
    expect((plan.fields as Array<{componentCount:number}>).map(f=>f.componentCount)).toEqual([2,2,1,1]);
  });
  it('新站点院系、学历性质、项目和语言字段保留各自来源分区', () => {
    const fields=FormFields({mode:{role:'combobox',name:'学历性质',section:'教育经历'},faculty:{role:'textbox',name:'所在院系全称',section:'教育经历'},role:{role:'textbox',name:'职位名称',section:'项目经历'},url:{role:'textbox',name:'项目链接',section:'项目经历'},language:{role:'combobox',name:'语言',section:'语言能力'},level:{role:'combobox',name:'掌握程度',section:'语言能力'}});
    expect(fields.map(f=>f.semantic.concept)).toEqual(['education.educationMode','education.department','project.role','project.url','language.name','language.proficiency']);
    const sources={profiles:[{id:'edu',category:'education',content:'[教育经历]\n学习形式：全日制\n学院（院系）：计算机学院'},{id:'p',category:'project',content:'[项目经历]\n项目名称：工具\n职位：开发\n项目链接：https://example.com'},{id:'l',category:'skill_certificate',content:'[语言能力]\n外语语种：英语\n掌握程度：熟练'}]};
    const plan=CreateFormFillPlan(fields,sources);
    expect(plan.operations).toHaveLength(6);
    expect(plan.operations.every(op=>op.sourcePath.startsWith('profiles.'))).toBe(true);
    expect(BuildFormFacts({profiles:[{id:'l',category:'application',content:'[个人信息]\n掌握程度：熟练'}]}).facts).toHaveLength(0);
  });
  it('未知正文标签不会被短职位或机构名称及其控件 ID 覆盖', () => {
    const fields=FormFields({role:{role:'textbox',name:'职务描述',section:'工作经历'},company:{role:'textbox',name:'公司描述',id:'company',section:'工作经历'},school:{role:'textbox',name:'学校描述',section:'教育经历'}});
    expect(fields.map(f=>f.semantic.concept)).toEqual(['work.description','unknown','unknown']);
  });
  it('只有来源中的明确记录可申请增行，规划阶段不写入值且结构阶段不得登记为已填', () => {
    const fields=FormFields({degree:{role:'combobox',name:'学历',section:'教育经历',adapter:'feishu',nodeIdentity:'doc:1'}});
    const service=new BrowserFormReviewService();
    const sources={profiles:[{id:'p1',category:'project',content:'[项目经历]\n项目名称：项目甲'},{id:'p2',category:'project',content:'[项目经历]\n项目名称：项目乙'},{id:'l',category:'skill_certificate',content:'[语言能力]\n外语语种：英语'},{id:'w',title:'空工作档案',category:'work',content:''}]};
    const plan=service.Plan(fields,sources,0,'https://example.com') as {continuationId:string;structurePreparation:unknown[]};
    expect(plan.structurePreparation).toEqual([{section:'project',targetRecordCount:2},{section:'language',targetRecordCount:1}]);
    expect(service.HasExpectedValues('https://example.com')).toBe(false);
    const execution=service.Compile(plan.continuationId,[],fields,1,'https://example.com',1);
    expect(execution.structurePreparation?.map(({documentIdentity,...request})=>request)).toEqual(plan.structurePreparation);
    expect(execution.structurePreparation?.every(request=>request.documentIdentity==='doc')).toBe(true);
    expect(execution.operations).toHaveLength(0);
    expect(()=>service.Compile(plan.continuationId,[],fields,2,'https://example.com',1)).toThrow('already executed');
    expect(service.HasExpectedValues('https://example.com')).toBe(false);
    const unrelated=new BrowserFormReviewService().Plan(fields.map(f=>({...f,interaction:{...f.interaction,adapter:undefined}})),sources,0,'https://example.com');
    expect(unrelated.structurePreparation).toEqual([]);
  });
  it('Moka 生日年月控件声明精度后可核验，普通生日控件仍严格比较日', () => {
    const name='__avery_field__'+Buffer.from(JSON.stringify({l:'出生日期 (年龄)',s:'personal',t:'moka',dp:'yearMonth',j:'doc:1'})).toString('base64url');
    const field=FormFields({target:{role:'combobox',name,currentValue:'2000-01'}})[0]!;
    const operation={kind:'custom_date' as const,ref:'@target',key:'birthDate',occurrence:0,value:'2000-01-15',label:field.label,sourceTitle:'合成个人资料',sourcePath:'x',sourcePaths:['x'],concept:'personal.birthDate',strategy:'exact' as const};
    expect(field.interaction.valuePrecision).toBe('yearMonth');
    expect(OperationValueMatches(field,operation)).toBe(true);
    expect(OperationValueMatches({...field,interaction:{...field.interaction,valuePrecision:undefined}},operation)).toBe(false);
    expect(OperationValueMatches({...field,currentValue:'2000-01-16'},operation)).toBe(false);
  });
  it('校园实践不能自动借用项目经历的名称、日期和描述', () => {
    const fields=FormFields({name:{role:'textbox',name:'实践名称',section:'校园实践'},start:{role:'combobox',name:'开始时间',section:'校园实践'},description:{role:'textbox',name:'实践描述',section:'校园实践'}});
    expect(fields.map(f=>f.semantic.concept)).toEqual(['campus.name','campus.startDate','campus.description']);
    const sources={profiles:[{id:'project',title:'项目',category:'project',content:'[项目经历]\n项目名称：研发工具\n开始时间：2024-09\n项目描述：实现功能'}]};
    expect(CreateFormFillPlan(fields,sources).operations).toHaveLength(0);
    const campus={profiles:[{id:'campus',title:'实践',category:'other',content:'[校园实践]\n实践名称：志愿服务\n开始时间：2024-09\n实践描述：参与活动'}]};
    expect(CreateFormFillPlan(fields,campus).operations).toHaveLength(3);
  });

  it('到岗周期枚举不按日期打开日历，不把旧日期推断成一周内', () => {
    const fields=FormFields({availability:{role:'combobox',name:'到岗时间',adapter:'beisen',interactionKind:'select',nodeIdentity:'doc:1'}});
    const sources={profiles:[{id:'pref',title:'求职意向',category:'job_intention',content:'[求职意向]\n预计入职时间：2026-01-01'}]};
    const review=new BrowserFormReviewService();
    const plan=review.Plan(fields,sources,1,'https://example.com') as {continuationId:string;fields:Array<{fieldId:string;suggestedFactId:string}>};
    const compiled=review.Compile(plan.continuationId,plan.fields.map(f=>({fieldId:f.fieldId,factId:f.suggestedFactId})),fields,2,'https://example.com',1);
    expect(compiled.operations.map(op=>[op.kind,op.value])).toEqual([['custom_select','2026-01-01']]);
    expect(FormValuesMatch('availability','2026-01-01','一周内')).toBe(false);
    compiled.operations[0]!.confirmationRequired=true;
    review.RecordExecution(compiled,'https://example.com',[]);
    const verification=review.Validate([{...fields[0]!,currentValue:'',filled:false}],'https://example.com');
    expect(verification.businessValid).toBeNull();
    expect(verification.fieldChecks[0]?.status).toBe('needs_confirmation');
    const pendingField={...fields[0]!,currentValue:'',filled:false};
    const nativePlace=FormFields({region:{role:'combobox',name:'籍贯',adapter:'beisen',nodeIdentity:'doc:2',currentValue:'',filledState:false}})[0]!;
    const highlights=review.HighlightReview([pendingField,nativePlace],'https://example.com');
    expect(highlights.pending.map(value=>value.nodeIdentity)).toEqual(['doc:1']);
    expect(highlights.referenceSkipped.map(value=>value.nodeIdentity)).toEqual(['doc:2']);
    expect(highlights.verified).toHaveLength(0);
    expect(review.Validate([{...fields[0]!,currentValue:'一周内',filled:true}],'https://example.com').fieldChecks[0]?.status).toBe('mismatch');
  });
  it('仅城市展示不能证明完整地区，同节点未失效路径凭据才可补足证据', () => {
    const fields=FormFields({region:{role:'combobox',name:'现居住地',nodeIdentity:'doc:1',currentValue:'佛山市'}});
    const plan=CreateFormFillPlan(fields,{profiles:[{id:'personal',title:'个人信息',category:'basic_info',content:'现居住地：广东省佛山'}]});
    // 独立构造操作以覆盖既有值的后置核验，不触发规划阶段的覆盖规则。
    const operation={kind:'custom_select' as const,ref:'@region',key:'residence',occurrence:0,value:'广东省佛山',label:'现居住地',sourceTitle:'个人信息',sourcePath:'x',sourcePaths:['x'],concept:'personal.currentRegion',strategy:'exact' as const,targetNodeIdentity:'doc:1'};
    const field=fields[0]!;
    expect(plan.operations).toHaveLength(0);
    expect(OperationValueMatches(field,operation)).toBe(false);
    const proof={kind:'region_path' as const,token:'11111111-1111-4111-8111-111111111111',path:['广东省','佛山市'],retainedValue:'佛山市'};
    expect(OperationValueMatches({...field,selectionProof:proof},{...operation,selectionProof:proof})).toBe(true);
    expect(FindOperationField([{...field,context:{...field.context,recordIdentity:'record:2'}}],{...operation,targetRecordIdentity:'record:1'})).toBeUndefined();
    expect(OperationValueMatches(field,{...operation,selectionProof:proof})).toBe(false);
    expect(OperationValueMatches({...field,nodeIdentity:'doc:2',selectionProof:proof},{...operation,selectionProof:proof})).toBe(false);
    expect(OperationValueMatches({...field,selectionProof:{...proof,token:'22222222-2222-4222-8222-222222222222'}},{...operation,selectionProof:proof})).toBe(false);
    expect(OperationValueMatches({...field,selectionProof:proof},{...operation,value:'河北省佛山',selectionProof:proof})).toBe(false);
    expect(ParseFormSelectionProof({...proof,path:['广东省',42]})).toBeUndefined();
  });
  it('保留带单位的身高体重及成绩排名的独立含义', () => {
    const fields = FormFields({
      height: {role:'textbox',name:'身高(厘米)',section:'个人信息'},
      weight: {role:'textbox',name:'体重(公斤)',section:'个人信息'},
      gpa: {role:'textbox',name:'个人成绩',section:'教育经历'},
      max: {role:'textbox',name:'满分成绩',section:'教育经历'},
      rank: {role:'combobox',name:'成绩排名',section:'教育经历'},
      english: {role:'combobox',name:'英语等级',section:'个人信息'},
      score: {role:'textbox',name:'英语等级成绩',section:'个人信息'},
    });
    expect(fields.map(f=>f.semantic.concept)).toEqual(['personal.height','personal.weight','education.gpa','education.maxGrade','education.ranking','personal.englishLevel','personal.englishScore']);
    const facts = BuildFormFacts({profiles:[{id:'education',title:'教育记录',category:'education',content:'[教育经历]\n学校：某大学\n成绩（GPA）：3.8\n专业排名：前10%'}]}).facts;
    expect(facts.find(f=>f.key==='gpa')?.value).toBe('3.8');
    expect(facts.find(f=>f.key==='ranking')?.value).toBe('前10%');
  });

  it('英语等级与学习形式仅合并确定等价的枚举', () => {
    expect(FormValuesMatch('educationType','全日制','全国普通高等院校全日制')).toBe(true);
    expect(FormValuesMatch('educationType','非全日制','全日制')).toBe(false);
    expect(FormValuesMatch('englishLevel','大学英语四级','四级')).toBe(true);
    expect(FormValuesMatch('englishLevel','大学英语六级','四级')).toBe(false);
  });

  it('固定小数位不改变成绩，年月控件仅忽略自己无法承载的日精度', () => {
    expect(FormValuesMatch('gpa','2.8','2.80')).toBe(true);
    expect(FormValuesMatch('gpa','2.8/4','2.8')).toBe(false);
    expect(FormValuesMatch('startDate','2023-09-01','2023-09','yearMonth')).toBe(true);
    expect(FormValuesMatch('startDate','2023-09-15','2023-09-16','yearMonth')).toBe(false);
    expect(FormValuesMatch('birthDate','2000-01-15','2000-01')).toBe(false);
  });

  it('摘要和同一教育经历能建议同一来源，第二条教育记录仍不能复用', () => {
    const fields=FormFields({
      summary:{role:'combobox',name:'最高学历',section:'个人信息',recordIndex:0},
      graduation:{role:'combobox',name:'毕业时间',section:'个人信息',recordIndex:0},
      degree:{role:'combobox',name:'学历',section:'教育经历',recordIndex:0},
      end:{role:'combobox',name:'结束时间',section:'教育经历',recordIndex:0},
    });
    const plan=CreateFormFillPlan(fields,{profiles:[{id:'education',title:'某大学',category:'education',content:'[教育经历]\n学历：本科\n结束时间：2027-06'}]});
    expect(fields.map(f=>f.context.section)).toEqual(['education','education','education','education']);
    expect(plan.operations.map(op=>op.label).sort()).toEqual(['最高学历','毕业时间','学历','结束时间'].sort());
  });

  it('薪资字段保留单位证据，规划和显式执行使用相同倍率', () => {
    const fields=FormFields({monthly:{role:'textbox',name:'期望月薪【单位:K(千),如1-2K】'},annual:{role:'textbox',name:'期望年薪【单位:W(万),如1-2W】'}});
    const sources={profiles:[{id:'pref',title:'薪资',category:'job_intention',content:'[求职意向]\n期望薪资：8000元/月'}]};
    expect(fields.map(f=>f.semantic.concept)).toEqual(['preference.expectedSalary','preference.expectedAnnualSalary']);
    expect(CreateFormFillPlan(fields,sources).operations.map(op=>op.value)).toEqual(['8','9.6']);
    const facts=BuildFormFacts(sources).facts;
    expect(CreateFormFillPlan(fields,sources).operations[1]?.sourcePaths).toEqual([facts.find(fact=>fact.key==='salary')?.sourcePath]);
    const review=new BrowserFormReviewService();
    const plan=review.Plan(fields,sources,1,'https://example.com') as {continuationId:string;fields:Array<{fieldId:string;suggestedFactId:string}>};
    const compiled=review.Compile(plan.continuationId,plan.fields.map(f=>({fieldId:f.fieldId,factId:f.suggestedFactId})),fields,2,'https://example.com',1);
    expect(compiled.operations.map(op=>[op.value,op.expectedValue])).toEqual([['8','8'],['9.6','9.6']]);
    expect(SalaryValueForForm('8000','期望月薪【单位:K】')).toBeUndefined();
    expect(SalaryValueForForm('8-10千元/月','期望年薪【单位:W】')).toBe('9.6-12');
  });

  it('单选快路径拒绝模型脚本、任意目标和非枚举动作', () => {
    const request={nodeIdentity:'doc-123:7',label:'政治面貌',key:'politicalStatus',value:'群众',timeoutMs:1000};
    expect(ParsePhoenixSelectRequest(request)).toEqual(request);
    expect(ParsePhoenixSelectRequest({...request,selector:'button[type=submit]'})).toBeUndefined();
    expect(ParsePhoenixSelectRequest({...request,key:'submit'})).toBeUndefined();
    expect(ParsePhoenixSelectRequest({...request,nodeIdentity:'arbitrarySelector'})).toBeUndefined();
    expect(ParsePhoenixSelectRequest({...request,timeoutMs:60_000})).toBeUndefined();
    expect(ParsePhoenixSelectRequest({...request,key:'ethnicity'})).toBeUndefined();
  });

  it('带确认的单选面板选择真正单选图标，地区中间层仍只展开文字', () => {
    const refs={text:{role:'button',name:'__avery_dynamic_option__:汉族'},radio:{role:'radio',name:'__avery_dynamic_option__:汉族'}};
    expect(DynamicOptionMatch({refs,optionObservation:{scoped:true,selectionMode:'single_confirmed'}},'ethnicity','汉族',new Set())?.ref).toBe('@radio');
    expect(DynamicOptionMatch({refs:{text:{role:'button',name:'广东省'},radio:{role:'radio',name:'广东省'}}},'hukou','广东省佛山市',new Set())?.ref).toBe('@text');
  });

  it('日期执行器与来源验证共用完整日期解析，不接收非法日或尾随文字', () => {
    expect(ParseDateTarget('2024-02-29')).toEqual({year:2024,month:2,day:29});
    expect(ParseDateTarget('2025-02-29')).toBeUndefined();
    expect(ParseDateTarget('2024-02-29 未确认')).toBeUndefined();
  });
});
