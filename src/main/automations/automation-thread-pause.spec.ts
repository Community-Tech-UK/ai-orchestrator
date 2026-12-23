import { EventEmitter } from 'events';
import { expect, it, vi } from 'vitest';
import type { InstanceManager } from '../instance/instance-manager';
import type { InstanceSendInputOptions } from '../instance/instance-input-cancellation';
import { createMigrationsTable, createTables, runMigrations } from '../persistence/rlm/rlm-schema';
import { pauseConsults } from '../work-admission/consult-admission';
import { WorkAdmission } from '../work-admission/work-admission';
import { AutomationStore } from './automation-store';
import { AutomationRunner } from './automation-runner';
import { getAutomationEvents, resetAutomationEventsForTesting } from './automation-events';
import { createGlobalPauseRuntime } from '../global-pause/global-pause-runtime';
import { GlobalPauseService } from '../global-pause/global-pause-service';
import { GlobalPauseUnsafeError } from '../global-pause/global-pause-runtime.types';
import { GlobalPauseStore } from '../global-pause/global-pause-store';
import { useSqliteTemplate } from '../db/sqlite-template.test-helpers';

const ports=vi.hoisted(()=>({store:null as unknown,runner:null as unknown,revive:vi.fn()}));
vi.mock('electron',()=>({app:{getPath:()=>'/tmp/ai-orchestrator-test'},powerMonitor:new EventEmitter()}));
vi.mock('../plugins/hook-emitter',()=>({emitPluginHook:vi.fn()}));
vi.mock('../session/session-revival-service',()=>({SessionRevivalService:class{revive=ports.revive;}}));
vi.mock('../session/session-queue-service',()=>({getSessionQueueService:()=>({reassignQueue:vi.fn()})}));
vi.mock('./index',()=>({getAutomationStore:()=>ports.store,getAutomationRunner:()=>ports.runner}));
vi.mock('../session/session-admission-service',()=>({getSessionAdmissionService:()=>({registerRedeliveryHandler:vi.fn(),admitAutomatedWrite:()=>({kind:'admitted',admissionId:'receipt'}),markDelivered:vi.fn(),markFailed:vi.fn()})}));

const rlmTemplate = useSqliteTemplate((db) => {
  createTables(db);
  createMigrationsTable(db);
  runMigrations(db);
});
it.each([
  {dispatched:false,recorded:false,pickup:false,stopFails:false,closed:false,manualFinished:false,duringResume:false},
  {dispatched:true,recorded:false,pickup:false,stopFails:false,closed:false,manualFinished:false,duringResume:false},
  {dispatched:true,recorded:true,pickup:false,stopFails:false,closed:false,manualFinished:false,duringResume:false},
  {dispatched:true,recorded:true,pickup:true,stopFails:false,closed:false,manualFinished:false,duringResume:false},
  {dispatched:true,recorded:true,pickup:false,stopFails:true,closed:false,manualFinished:false,duringResume:false},
  {dispatched:true,recorded:true,pickup:false,stopFails:false,closed:true,manualFinished:false,duringResume:false},
  {dispatched:true,recorded:true,pickup:true,stopFails:false,closed:false,manualFinished:true,duringResume:false},
  {dispatched:true,recorded:true,pickup:false,stopFails:false,closed:false,manualFinished:false,duringResume:true},
])('resumes thread wakeup once across the provider boundary: %j',async({dispatched,recorded,pickup,stopFails,closed,manualFinished,duringResume})=>{
  GlobalPauseService._resetForTesting(); WorkAdmission._resetForTesting(); resetAutomationEventsForTesting();
  const db=rlmTemplate.open();
  const store=new AutomationStore(db,{prepare:async()=>[],replacePrepared:()=>undefined,listForAutomation:async()=>[]} as never);
  let entered!:()=>void;const sending=new Promise<void>(resolve=>{entered=resolve;});
  const providerMessages:string[]=[];
  const chat={id:'chat',displayName:'Chat',workingDirectory:'/tmp',provider:'codex',status:'busy',parentId:null,outputBuffer:[{type:'assistant',content:'Old pause note',timestamp:1}] as {type:string;content:string;timestamp:number}[]};
  let calls=0; let takeoverTriggered=false;
  const sendInput=vi.fn(async(_id:string,prompt:string,_attachments:unknown,options:InstanceSendInputOptions={})=>{
    calls++;
    if(calls===1){
      if(dispatched){options.beforeProviderDispatch?.();providerMessages.push(prompt);}
      entered();await new Promise<void>((_resolve,reject)=>options.signal?.addEventListener('abort',()=>reject(options.signal?.reason),{once:true}));
    }else{
      if(duringResume&&!takeoverTriggered&&prompt!=='James picked up during Resume'){
        takeoverTriggered=true;service.manualInput('chat');
        await manager.sendInput('chat','James picked up during Resume',undefined,{});
      }
      options.signal?.throwIfAborted();
      options.beforeProviderDispatch?.();providerMessages.push(prompt);
      manager.emit('provider:normalized-event',{instanceId:'chat',event:{kind:'output',messageType:'assistant',content:'Completed original work'}});
      manager.emit('provider:normalized-event',{instanceId:'chat',event:{kind:'complete'}});
    }
  });
  const terminateInstance=vi.fn();
  let stopFailed=false;
  const waitForInstanceSettled=vi.fn(async()=>{if(stopFails&&!stopFailed){stopFailed=true;throw new Error('Thread turn is still stopping');}return {...chat,status:'idle'};});
  const manager=Object.assign(new EventEmitter(),{sendInput,terminateInstance,getAllInstances:()=>recorded?[chat]:[],getInstance:()=>chat,interruptInstance:vi.fn(),waitForInstanceSettled});
  ports.revive.mockResolvedValue({status:'live',instanceId:'chat',restoreMode:'native-resume'});
  const runner=new AutomationRunner(store,undefined,Date.now,undefined,undefined,undefined,undefined,()=>false,async(_run,_store,dispatch)=>dispatch());runner.initialize(manager as unknown as InstanceManager);ports.store=store;ports.runner=runner;
  const automation=await store.create({name:'Wake',schedule:{type:'cron',expression:'0 * * * *',timezone:'UTC'},destination:{kind:'thread',instanceId:'chat',reviveIfArchived:true},action:{prompt:'Original wakeup',workingDirectory:'/tmp'}},1000);
  const firing=runner.fire(automation.id,{trigger:'manual'});await sending;const run=store.listActiveRuns()[0];
  const runtime=createGlobalPauseRuntime(manager as unknown as InstanceManager);runtime.level=()=>3;runtime.runningWork=undefined;runtime.engines=async()=>[{kind:'automation-run',id:run.id,displayName:'Wake'}];
  const service=GlobalPauseService.getInstance({store:new GlobalPauseStore(db),runtime});
  let terminalEvents=0;
  getAutomationEvents().on('automation:run-terminal',({runId}:{runId:string})=>{terminalEvents++;service.voidTarget(runId,'scheduled-job-ended');});
  const pausing=service.pauseForRestart({withNotes:false});
  if(stopFails){
    await vi.waitFor(()=>expect(stopFailed).toBe(true));
    expect(service.getState().phase).toBe('collecting');
    await pauseConsults();
  }
  await pausing;await firing;
  const afterPause=store.getRun(run.id);
  expect(afterPause?.instanceId).toBe(dispatched?'chat':null);
  if(pickup){
    service.manualInput('chat');await manager.sendInput('chat','James picked up the chat',undefined,{});
    if(manualFinished){chat.status='idle';chat.outputBuffer.push({type:'assistant',content:'Manual continuation completed',timestamp:Date.now()});}
  }
  if(closed) service.voidTarget('chat','session-closed');
  await service.resume();
  if(duringResume) expect(providerMessages).toEqual(['Original wakeup','James picked up during Resume']);
  else if(closed) expect(providerMessages).toEqual(['Original wakeup']);
  else if(pickup){
    expect(providerMessages).toEqual(['Original wakeup','James picked up the chat']);

  }else if(dispatched){
    expect(providerMessages).toHaveLength(2);
    expect(providerMessages[1]).toContain('<saved-automation-request>\nOriginal wakeup');
  }else expect(providerMessages).toEqual(['Original wakeup']);
  expect(store.getRun(run.id)?.status).toBe(closed||pickup||duringResume?'cancelled':'succeeded');
  expect(providerMessages.filter(message=>message==='Original wakeup')).toHaveLength(1);
  expect(terminateInstance).not.toHaveBeenCalled();
  runner.cancelRunForGlobalPause(run.id,'Repeated ownership notification');
  expect(terminalEvents).toBe(1);
  GlobalPauseService._resetForTesting();WorkAdmission._resetForTesting();resetAutomationEventsForTesting();db.close();
});

/** A wake-up into a busy chat, stopped at the point where its message is being handed over, or just before it is. */
async function deliveringWakeup({heldBeforeDispatch=false}={}){
  GlobalPauseService._resetForTesting(); WorkAdmission._resetForTesting(); resetAutomationEventsForTesting();
  const db=rlmTemplate.open();
  const store=new AutomationStore(db,{prepare:async()=>[],replacePrepared:()=>undefined,listForAutomation:async()=>[]} as never);
  const session=(id:string)=>({id,displayName:id,workingDirectory:'/tmp',provider:'codex',status:'busy',parentId:null,outputBuffer:[{type:'user',content:'Hello',timestamp:1}]});
  const chat=session('chat');const instances=[chat];const messages:string[]=[];
  let entered!:()=>void;const sending=new Promise<void>(resolve=>{entered=resolve;});let finishTurn!:()=>void;
  const manager=Object.assign(new EventEmitter(),{
    sendInput:vi.fn(async(_id:string,prompt:string,_attachments:unknown,options:InstanceSendInputOptions={})=>{
      if(heldBeforeDispatch){
        heldBeforeDispatch=false;
        await new Promise<void>((_resolve,reject)=>{options.signal?.addEventListener('abort',()=>reject(options.signal?.reason),{once:true});entered();});
      }
      options.beforeProviderDispatch?.();messages.push(prompt);
      if(messages.length>1)return;
      // As with Codex, the first send lasts as long as its turn.
      await new Promise<void>((resolve,reject)=>{finishTurn=()=>{options.onProviderInputDelivered?.();chat.status='idle';resolve();};
        options.signal?.addEventListener('abort',()=>reject(options.signal?.reason),{once:true});entered();});
    }),
    terminateInstance:vi.fn(),getAllInstances:()=>instances,getInstance:(id:string)=>instances.find(instance=>instance.id===id),
    interruptInstance:vi.fn((id:string)=>{instances.find(instance=>instance.id===id)!.status='idle';}),waitForInstanceSettled:vi.fn(async()=>chat)});
  ports.revive.mockImplementation(async({instanceId}:{instanceId:string})=>({status:'live',instanceId,restoreMode:'native-resume'}));
  const runner=new AutomationRunner(store,undefined,Date.now,undefined,undefined,undefined,undefined,()=>false,async(_run,_store,dispatch)=>dispatch());runner.initialize(manager as unknown as InstanceManager);ports.store=store;ports.runner=runner;
  const automation=await store.create({name:'Wake',schedule:{type:'cron',expression:'0 * * * *',timezone:'UTC'},destination:{kind:'thread',instanceId:'chat',reviveIfArchived:true},action:{prompt:'Original wakeup',workingDirectory:'/tmp'}},1000);
  const firing=runner.fire(automation.id,{trigger:'manual'});await sending;const run=store.listActiveRuns()[0];
  const runtime=createGlobalPauseRuntime(manager as unknown as InstanceManager);runtime.level=()=>1;runtime.runningWork=undefined;
  const service=GlobalPauseService.getInstance({store:new GlobalPauseStore(db),runtime});
  return {store,chat,instances,messages,manager,runner,firing,run,runtime,service,session,finishTurn:()=>finishTurn(),
    complete:async()=>{
      manager.emit('provider:normalized-event',{instanceId:'chat',event:{kind:'output',messageType:'assistant',content:'Completed original work'}});
      manager.emit('provider:normalized-event',{instanceId:'chat',event:{kind:'complete'}});
      await vi.waitFor(()=>expect(store.getRun(run.id)?.status).toBe('succeeded'));
    },
    close:()=>{GlobalPauseService._resetForTesting();WorkAdmission._resetForTesting();resetAutomationEventsForTesting();db.close();}};
}

it('finishes Resume once a held wakeup has been sent to its chat, not when its turn ends',async()=>{
  const wakeup=await deliveringWakeup({heldBeforeDispatch:true});
  wakeup.runtime.sessions=()=>[];wakeup.runtime.engines=async()=>[{kind:'automation-run',id:wakeup.run.id,displayName:'Wake'}];
  await wakeup.service.pauseForRestart({withNotes:false});await wakeup.firing;
  expect(wakeup.store.getRun(wakeup.run.id)).toMatchObject({status:'running',instanceId:null});
  await wakeup.service.resume();
  expect(wakeup.messages).toEqual(['Original wakeup']);
  expect(wakeup.service.getState()).toMatchObject({phase:'none',summary:'Resumed 1 pieces of work.'});
  expect(wakeup.store.getRun(wakeup.run.id)?.status).toBe('running');
  wakeup.finishTurn();
  await vi.waitFor(()=>expect(wakeup.store.getRun(wakeup.run.id)?.status).toBe('succeeded'));
  wakeup.close();
});

it('does not wait for the turn of a wakeup that was already starting when Resume reached it',async()=>{
  const wakeup=await deliveringWakeup();
  await wakeup.runner.resumePendingRunForGlobalPause(wakeup.run.id);
  expect(wakeup.store.getRun(wakeup.run.id)?.status).toBe('running');
  wakeup.finishTurn();await wakeup.firing;
  expect(wakeup.messages).toEqual(['Original wakeup']);
  expect(wakeup.store.getRun(wakeup.run.id)?.status).toBe('succeeded');
  wakeup.close();
});

it('continues a wakeup whose delivery a failed pause cut off, once',async()=>{
  const wakeup=await deliveringWakeup();
  // As when a repository job will not stop: deliveries have been cut off, but no running job has been stopped yet.
  wakeup.runtime.pauseEngines=async()=>{await pauseConsults();throw new Error('A repository job is still stopping');};
  await expect(wakeup.service.pauseForRestart({withNotes:false})).rejects.toThrow('still stopping');await wakeup.firing;
  expect(wakeup.manager.interruptInstance).toHaveBeenCalledTimes(1);
  await wakeup.service.resume();
  expect(wakeup.messages).toHaveLength(2);
  expect(wakeup.messages[1]).toContain('Harness paused you');
  expect(wakeup.messages[1]).toContain('<saved-automation-request>\nOriginal wakeup');
  await wakeup.complete();wakeup.close();
});

it.each(['after','before'] as const)('leaves a wakeup alone when the pause failed before cutting its delivery off (its turn ends %s Resume)',async ends=>{
  const wakeup=await deliveringWakeup();
  wakeup.runtime.pauseEngines=async()=>{throw new Error('Queue checkpoint could not finish');};
  await expect(wakeup.service.pauseForRestart({withNotes:false})).rejects.toThrow('Queue checkpoint');
  if(ends==='before'){wakeup.finishTurn();await wakeup.firing;}
  await wakeup.service.resume();
  if(ends==='after'){expect(wakeup.store.getRun(wakeup.run.id)?.status).toBe('running');wakeup.finishTurn();await wakeup.firing;}
  expect(wakeup.manager.interruptInstance).not.toHaveBeenCalled();
  expect(wakeup.messages).toHaveLength(1);
  expect(wakeup.store.getRun(wakeup.run.id)?.status).toBe('succeeded');
  wakeup.close();
});

it('leaves a wakeup alone while its message is still waiting to reach an idle chat',async()=>{
  const wakeup=await deliveringWakeup();
  wakeup.chat.status='idle';
  wakeup.runtime.pauseEngines=async()=>{throw new Error('Queue checkpoint could not finish');};
  await expect(wakeup.service.pauseForRestart({withNotes:false})).rejects.toThrow('Queue checkpoint');
  await wakeup.service.resume();
  wakeup.finishTurn();await wakeup.firing;
  expect(wakeup.messages).toHaveLength(1);
  expect(wakeup.store.getRun(wakeup.run.id)?.status).toBe('succeeded');
  wakeup.close();
});

it('continues a thread job whose turn ended by itself before a pause that never reached its chat',async()=>{
  const wakeup=await deliveringWakeup();
  // A first pause and Resume leaves the job running in its chat, followed by the runner.
  await wakeup.service.pauseForRestart({withNotes:false});await wakeup.firing;await wakeup.service.resume();
  expect(wakeup.messages).toHaveLength(2);
  wakeup.chat.status='busy';wakeup.instances.unshift(wakeup.session('stuck'));
  const pauseEngines=wakeup.runtime.pauseEngines;
  wakeup.runtime.pauseEngines=async entries=>{wakeup.chat.status='idle';await pauseEngines(entries);};
  wakeup.runtime.interruptSession=async()=>{throw new GlobalPauseUnsafeError('A session could not be stopped');};
  await expect(wakeup.service.pauseForRestart({withNotes:false})).rejects.toThrow('could not be stopped');
  await wakeup.service.resume();
  expect(wakeup.messages.slice(2).filter(message=>message.includes('Original wakeup'))).toHaveLength(1);
  await wakeup.complete();wakeup.close();
});
