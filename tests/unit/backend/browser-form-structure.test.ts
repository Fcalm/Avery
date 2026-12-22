import {describe,it,expect} from 'vitest';
import {BrowserFormDriver} from '../../../apps/backend/src/modules/browser/adapters/browser-form-driver';
import {AgentBrowserError} from '../../../apps/backend/src/modules/browser/domain/form-model';

describe('来源支持的空记录准备',()=>{
  it('点击结果未知时停止增行，不重放、不填写值',async()=>{
    const commands:string[][]=[];
    const driver=new BrowserFormDriver({pageRevision:()=>1,delay:async()=>{},runCommand:async(command)=>{
      commands.push(command);
      if(command[0]==='snapshot')return {success:true,data:{refs:{e1:{name:'__avery_add_record__:project:0'}}}};
      if(command[0]==='click')throw new AgentBrowserError('BROWSER_COMMAND_TIMEOUT','Unknown click result',true);
      return {success:true,data:{result:{supported:true,count:0,ready:true,marker:'__avery_add_record__:project:0'}}};
    }});
    const request={section:'project' as const,targetRecordCount:2,documentIdentity:'doc'};
    await expect(driver.PrepareStructure([request],{})).rejects.toMatchObject({statusUnknown:true});
    await expect(driver.PrepareStructure([request],{})).rejects.toMatchObject({statusUnknown:true});
    expect(commands.filter(c=>c[0]==='click')).toHaveLength(1);
    expect(commands.some(c=>['fill','select','batch'].includes(c[0]!))).toBe(false);
  });
  it('已存在或不支持的结构不点击、不删除记录',async()=>{
    const commands:string[][]=[];
    const driver=new BrowserFormDriver({pageRevision:()=>1,delay:async()=>{},runCommand:async(command)=>{commands.push(command);return {success:true,data:{result:{supported:true,count:3,ready:false}}};}});
    expect(await driver.PrepareStructure([{section:'project',targetRecordCount:2,documentIdentity:'doc'}],{})).toEqual({changed:false,addedRecords:0});
    expect(commands.every(c=>c[0]==='eval')).toBe(true);
  });
});
