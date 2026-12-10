import { realpathSync } from 'node:fs';
import { asUnknownRecord } from './claude-cli-adapter.types';
import { ClaudeNativeHelpers } from './claude-native-helpers';
import {
  claudeSubagentTranscriptPath,
  locateClaudeSubagent,
  readClaudeSubagentTranscriptModel,
  sumClaudeSubagentTranscriptUsage,
  type ClaudeSubagentMeta,
  type ClaudeSubagentTranscriptUsage,
  type ClaudeTranscriptLocation,
} from './claude-subagent-meta';
import { computeProviderTokenCost } from '../../../shared/data/model-pricing';
export { claudeTranscriptLocation } from './claude-subagent-meta';
export type ClaudeSubagentModelSource = 'stream' | 'transcript' | 'requested';
export interface ClaudeSubagentUsage {
  toolUseId:string;
  finalContextTokens:number;
  toolUses:number;
  durationMs:number;
  final:boolean;
  /** Final samples only: the model the helper really ran (T6 / K3.8). */
  model?:string;
  modelSource?:ClaudeSubagentModelSource;
  /** Final samples only, from the helper's own meta file (T6 step 3). */
  agentType?:string;
  fork?:boolean;
  depth?:number;
  mode?:'foreground'|'background';
  /** Final samples only: usage summed from the helper's own transcript. */
  transcriptUsage?:{
    inputTokens:number;
    outputTokens:number;
    cacheReadTokens:number;
    cacheWriteTokens:number;
    cacheWrite5mTokens:number;
    cacheWrite1hTokens:number;
  };
  /** Final samples only: cost computed from transcript usage and the model's rate. */
  transcriptCost?:number;
}
/** Last context size is telemetry, not cumulative spend. No model-written text is retained. */
export function parseClaudeSubagentUsage(message:unknown):ClaudeSubagentUsage|null {
  const record=asUnknownRecord(message);
  const kind=record?.['subtype'] ?? record?.['type'];
  if (kind!=='task_progress' && kind!=='task_notification') return null;
  const usage=asUnknownRecord(record?.['usage']);
  const id=record?.['tool_use_id'] ?? record?.['toolUseId'] ?? record?.['task_id'];
  if (!usage || typeof id!=='string' || !id) return null;
  const value=(snake:string,camel:string):number|undefined=>{
    const count=usage[snake] ?? usage[camel];
    return typeof count==='number' && Number.isFinite(count) && count>=0 ? count : undefined;
  };
  const tokens=value('total_tokens','totalTokens'), tools=value('tool_uses','toolUses'), duration=value('duration_ms','durationMs');
  if (tokens===undefined || tools===undefined || duration===undefined) return null;
  return {toolUseId:id,finalContextTokens:tokens,toolUses:tools,durationMs:duration,final:kind==='task_notification'};
}
/** Where the helper files live: a value, or a function read only when a helper finishes (the session id can change). */
export type ClaudeTranscriptLocationSource=ClaudeTranscriptLocation|(()=>ClaudeTranscriptLocation|null)|null;
/** The cost-log fields for a finished helper; absent details stay absent. */
export function subagentAttributionDetails(sample:ClaudeSubagentUsage) {
  return {
    ...(sample.model ? {model:sample.model} : {}),
    ...(sample.modelSource ? {helperModelSource:sample.modelSource} : {}),
    ...(sample.agentType ? {helperAgentType:sample.agentType} : {}),
    ...(sample.fork!==undefined ? {helperFork:sample.fork} : {}),
    ...(sample.depth!==undefined ? {helperDepth:sample.depth} : {}),
    ...(sample.mode ? {helperMode:sample.mode} : {}),
    ...(sample.transcriptUsage ? {helperTranscriptUsage:sample.transcriptUsage} : {}),
    ...(sample.transcriptCost!==undefined ? {helperTranscriptCost:sample.transcriptCost} : {}),
  };
}
/** One run of a helper, from its start frame. A resumed helper starts a new run under a new tool-use id. */
interface HelperRun {
  /** A background helper keeps running after the main turn that started it ends. */
  background:boolean;
  /** Started by another helper: it ends with that one, not with the main turn. */
  nested:boolean;
}
const MAX_TRACKED=1000;
const SAFE_MODEL=/^[A-Za-z0-9._\[\]:-]{1,100}$/;
function remember<V>(map:Map<string,V>,key:string,value:V):void {
  map.delete(key);map.set(key,value);
  while (map.size>MAX_TRACKED) map.delete(map.keys().next().value!);
}
/** What a helper's file gained since `before` was taken: each figure clamped at zero, `models` only the entries after the earlier ones. */
function transcriptUsageSince(now:ClaudeSubagentTranscriptUsage,before:ClaudeSubagentTranscriptUsage):ClaudeSubagentTranscriptUsage {
  const gain=(a:number,b:number)=>Math.max(0,a-b);
  return {
    inputTokens:gain(now.inputTokens,before.inputTokens),
    outputTokens:gain(now.outputTokens,before.outputTokens),
    cacheReadTokens:gain(now.cacheReadTokens,before.cacheReadTokens),
    cacheWriteTokens:gain(now.cacheWriteTokens,before.cacheWriteTokens),
    cacheWrite5mTokens:gain(now.cacheWrite5mTokens,before.cacheWrite5mTokens),
    cacheWrite1hTokens:gain(now.cacheWrite1hTokens,before.cacheWrite1hTokens),
    models:now.models.slice(before.models.length),
  };
}
/**
 * Helper transcript file -> whole-file totals already counted. A continued helper finishes again under a new tool-use id and the same agent id; only what its file gained since is booked.
 * Shared by every tracker in the app run, not held per tracker: an account switch or restart replaces the adapter (and its tracker) while the helper's file carries on, and a fresh tracker would book the whole file a second time.
 * Keyed by the file's real path, because every account profile's `projects/` folder links to one shared store. After an app restart a continued helper is counted from its start once.
 */
const countedByFile=new Map<string,ClaudeSubagentTranscriptUsage>();
/** Test access to the shared counted-file map. */
export function _countedHelperFilesForTesting():ReadonlyMap<string,ClaudeSubagentTranscriptUsage> {return countedByFile;}
function countedKey(location:ClaudeTranscriptLocation,agentId:string):string|undefined {
  const path=claudeSubagentTranscriptPath(location,agentId);
  if (!path) return undefined;
  try {return realpathSync(path);} catch {return path;}
}
/** Final samples are summed this long after the finish notification: the CLI appends the helper's own final transcript line just after it, so a sum taken at the notification frame books only part of the run (LT-1091). `flush()` settles earlier. */
export const FINAL_SETTLE_MS=2000;
export interface ClaudeSubagentUsageTrackerOptions {
  /** Called with each settled final sample; the per-host wiring emits it as `subagent_usage`. */
  onFinal?:(sample:ClaudeSubagentUsage)=>void;
  settleMs?:number;
}
export class ClaudeSubagentUsageTracker {
  private readonly samples=new Map<string,ClaudeSubagentUsage>();
  private readonly finished=new Set<string>();
  private readonly timers=new Map<string,ReturnType<typeof setTimeout>>();
  private readonly onFinal:((sample:ClaudeSubagentUsage)=>void)|undefined;
  private readonly settleMs:number;
  private readonly ids=new Map<string,string>();
  private readonly ignoredTasks=new Set<string>();
  /** Helper tool-use id -> model on the helper's own forwarded frames. */
  private readonly models=new Map<string,string>();
  /** Helper tool-use id -> agent id (names the helper's files). */
  private readonly agentIds=new Map<string,string>();
  private readonly runs=new Map<string,HelperRun>();
  private location:ClaudeTranscriptLocationSource=null;
  constructor(options?:ClaudeSubagentUsageTrackerOptions) {
    this.onFinal=options?.onFinal;
    this.settleMs=options?.settleMs ?? FINAL_SETTLE_MS;
  }
  setLocation(location:ClaudeTranscriptLocationSource):void {this.location=location;}
  /** A frame the CLI tagged with the tool call that started its helper; main-thread frames are ignored. */
  observeAssistant(message:unknown):void {
    const raw=asUnknownRecord(message);
    const parent=raw?.['parent_tool_use_id'];
    if (raw?.['type']!=='assistant' || typeof parent!=='string' || !parent) return;
    const model=asUnknownRecord(raw['message'])?.['model'];
    if (typeof model==='string' && model!=='<synthetic>' && SAFE_MODEL.test(model)) remember(this.models,parent,model);
  }
  observe(message:unknown):ClaudeSubagentUsage|null {
    const raw=asUnknownRecord(message);
    if (raw?.['task_type']==='local_bash' && typeof raw['task_id']==='string') {
      this.ignoredTasks.add(raw['task_id']);
      while (this.ignoredTasks.size>10000) this.ignoredTasks.delete(this.ignoredTasks.values().next().value!);
    }
    if (raw?.['subtype']==='task_started' && raw['task_type']==='local_agent'
      && typeof raw['task_id']==='string' && typeof raw['tool_use_id']==='string') {
      this.ids.set(raw['task_id'],raw['tool_use_id']);
      remember(this.agentIds,raw['tool_use_id'],raw['task_id']);
      const nested=typeof raw['spawn_depth']==='number' && raw['spawn_depth']>1;
      remember(this.runs,raw['tool_use_id'],{background:raw['is_backgrounded']===true,nested});
    }
    this.observeBackgrounding(raw);
    if (raw?.['task_type']==='local_bash' || (typeof raw?.['task_id']==='string' && this.ignoredTasks.has(raw['task_id']))) return null;
    const sample=parseClaudeSubagentUsage(message) ?? this.finishedWithoutUsage(raw);
    if (!sample) return null;
    sample.toolUseId=this.ids.get(sample.toolUseId) ?? sample.toolUseId;
    if (this.finished.has(sample.toolUseId) || this.timers.has(sample.toolUseId)) return null;
    this.samples.set(sample.toolUseId,sample);
    if (!sample.final) return sample;
    const timer=setTimeout(()=>{
      this.timers.delete(sample.toolUseId);
      try {this.settle(sample.toolUseId);} catch {/* telemetry must never break the turn */}
    },this.settleMs);
    timer.unref();
    this.timers.set(sample.toolUseId,timer);
    return null;
  }
  /** A foreground helper can be moved to the background while it runs. */
  private observeBackgrounding(raw:Record<string,unknown>|null):void {
    if (raw?.['subtype']!=='task_updated' || typeof raw['task_id']!=='string') return;
    const run=this.runs.get(this.ids.get(raw['task_id']) ?? '');
    const background=asUnknownRecord(raw['patch'])?.['is_backgrounded'];
    if (run && typeof background==='boolean') run.background=background;
  }
  /** A helper the CLI stops (an interrupt, a stop request) sends its finish notice with no usage: settle it on what it last reported. */
  private finishedWithoutUsage(raw:Record<string,unknown>|null):ClaudeSubagentUsage|null {
    if (raw?.['subtype']!=='task_notification' || typeof raw['task_id']!=='string') return null;
    const toolUseId=this.ids.get(raw['task_id']);
    if (!toolUseId || !this.runs.has(toolUseId)) return null;
    const last=this.samples.get(toolUseId) ?? {toolUseId,finalContextTokens:0,toolUses:0,durationMs:0};
    return {...last,final:true};
  }
  /** Settle a pending final now: sum its transcript, mark it done and hand the sample to `onFinal`. */
  private settle(id:string):void {
    const sample=this.samples.get(id);
    if (!sample) return;
    this.samples.delete(id);
    const enriched=this.enrich({...sample,final:true});
    this.finish(id);
    try {this.onFinal?.(enriched);} catch {/* telemetry must never break the turn */}
  }
  /** The main turn ended, so its foreground helpers are over. Background and nested helpers run on and settle from their own finish notice. */
  flush():ClaudeSubagentUsage[] {
    const runsOn=(run:HelperRun|undefined):boolean=>run!==undefined && (run.background || run.nested);
    for (const [id,run] of this.runs) if (!runsOn(run) && !this.samples.has(id)) this.runs.delete(id);
    return this.finalise([...this.samples.keys()].filter(id=>!runsOn(this.runs.get(id))));
  }
  /** The process is gone, so every helper is over: hand back what each one spent. */
  drain():ClaudeSubagentUsage[] {
    const unreported=[...this.runs.keys()].filter(id=>!this.samples.has(id));
    const finals=this.finalise([...this.samples.keys()]);
    for (const toolUseId of unreported) {
      const sample=this.enrich({toolUseId,finalContextTokens:0,toolUses:0,durationMs:0,final:true});
      this.finish(toolUseId);
      if (Object.values(sample.transcriptUsage ?? {}).some(count=>count>0)) finals.push(sample);
    }
    return finals;
  }
  private finalise(ids:string[]):ClaudeSubagentUsage[] {
    const finals:ClaudeSubagentUsage[]=[];
    for (const id of ids) {
      const sample=this.samples.get(id);
      if (!sample) continue;
      finals.push(this.enrich({...sample,final:true}));
      this.finish(id);
    }
    return finals;
  }
  /** Snapshot of helpers still in flight (not yet finalized). Only scalars; no model text. */
  getStoppedHelpers():Array<{toolUseId:string;agentId?:string;toolUses:number}> {
    const out:Array<{toolUseId:string;agentId?:string;toolUses:number}>=[];
    for (const sample of this.samples.values()) {
      if (sample.final) continue;
      out.push({toolUseId:sample.toolUseId,agentId:this.agentIds.get(sample.toolUseId),toolUses:sample.toolUses});
    }
    // A helper that has not reported progress yet is running all the same.
    for (const toolUseId of this.runs.keys()) {
      if (this.samples.has(toolUseId)) continue;
      out.push({toolUseId,agentId:this.agentIds.get(toolUseId),toolUses:0});
    }
    return out;
  }
  /** Add model and start details once, when the helper is done; every read is bounded and fail-soft. */
  private enrich(sample:ClaudeSubagentUsage):ClaudeSubagentUsage {
    const out:ClaudeSubagentUsage={...sample};
    const streamModel=this.models.get(sample.toolUseId);
    let agentId=this.agentIds.get(sample.toolUseId);
    let meta:ClaudeSubagentMeta|undefined;
    let transcriptModel:string|undefined;
    try {
      const location=typeof this.location==='function' ? this.location() : this.location;
      if (location) {
        const found=(agentId ? locateClaudeSubagent(location,{agentId}) : undefined)
          ?? locateClaudeSubagent(location,{toolUseId:sample.toolUseId});
        if (found) {
          agentId=found.agentId;meta=found.meta;
          if (!streamModel) transcriptModel=readClaudeSubagentTranscriptModel(location,{agentId});
          const whole=sumClaudeSubagentTranscriptUsage(location,{agentId});
          if (whole) {
            const key=countedKey(location,agentId);
            const before=key ? countedByFile.get(key) : undefined;
            const usage=before ? transcriptUsageSince(whole,before) : whole;
            if (key) remember(countedByFile,key,whole);
            out.transcriptUsage={
              inputTokens:usage.inputTokens,
              outputTokens:usage.outputTokens,
              cacheReadTokens:usage.cacheReadTokens,
              cacheWriteTokens:usage.cacheWriteTokens,
              cacheWrite5mTokens:usage.cacheWrite5mTokens,
              cacheWrite1hTokens:usage.cacheWrite1hTokens,
            };
            const model=streamModel ?? transcriptModel ?? meta?.requestedModel;
            if (model && whole.models.length>0) {
              const cost=computeProviderTokenCost('claude',model,{
                inputTokens:usage.inputTokens,
                outputTokens:usage.outputTokens,
                cacheReadTokens:usage.cacheReadTokens,
                cacheWriteTokens:usage.cacheWriteTokens,
                cacheWrite5mTokens:usage.cacheWrite5mTokens,
                cacheWrite1hTokens:usage.cacheWrite1hTokens,
              });
              if (cost!==undefined) out.transcriptCost=cost;
            }
          }
        }
      }
    } catch { /* telemetry must never break the turn */ }
    const model=streamModel ?? transcriptModel ?? meta?.requestedModel;
    if (model) {
      out.model=model;
      out.modelSource=streamModel ? 'stream' : transcriptModel ? 'transcript' : 'requested';
    }
    if (meta) {
      if (meta.agentType) out.agentType=meta.agentType;
      if (meta.isFork!==undefined) out.fork=meta.isFork;
      if (meta.spawnDepth!==undefined) out.depth=meta.spawnDepth;
      if (meta.requestShape) out.mode=meta.requestShape;
    }
    return out;
  }
  private finish(id:string):void {
    const timer=this.timers.get(id);
    if (timer) {clearTimeout(timer);this.timers.delete(id);}
    this.samples.delete(id);this.finished.add(id);this.models.delete(id);this.agentIds.delete(id);this.runs.delete(id);
    for (const [task,tool] of this.ids) if (tool===id) {this.finished.add(task);this.ids.delete(task);}
    while (this.finished.size>10000) this.finished.delete(this.finished.values().next().value!);
  }
}
interface Host {emit(event:string,...args:unknown[]):boolean}
const trackers=new WeakMap<Host,ClaudeSubagentUsageTracker>();
const nativeHelpers = new WeakMap<Host, ClaudeNativeHelpers>();
function updateNativeHelpers(host: Host, observe: (helpers: ClaudeNativeHelpers) => void): void {
  let helpers = nativeHelpers.get(host);
  if (!helpers) { helpers = new ClaudeNativeHelpers(); nativeHelpers.set(host, helpers); }
  const before = helpers.summary.running;
  observe(helpers);
  if (before !== helpers.summary.running) host.emit('native_helpers', helpers.summary);
}
const retainedRecorders=new WeakMap<Host,(sample:ClaudeSubagentUsage)=>void>();
/** Teardown can remove the adapter's listeners before it stops the process; what helpers spent must still be recorded. */
export function retainClaudeSubagentRecorder(host:Host,record:(sample:ClaudeSubagentUsage)=>void):void {
  retainedRecorders.set(host,record);
}
function deliverFinal(host:Host,sample:ClaudeSubagentUsage):void {
  if (!host.emit('subagent_usage',sample)) retainedRecorders.get(host)?.(sample);
}
function tracker(host:Host):ClaudeSubagentUsageTracker {
  let value=trackers.get(host);
  if (!value) {value=new ClaudeSubagentUsageTracker({onFinal:sample=>deliverFinal(host,sample)});trackers.set(host,value);}
  return value;
}
/** Expose the per-host tracker so a stop reporter can snapshot in-flight helpers. */
export function getClaudeSubagentTracker(host:Host):ClaudeSubagentUsageTracker {
  return tracker(host);
}
/** `location` names where the CLI keeps this session's helper files; pass it with every system frame (the session id can change). */
export function observeClaudeSubagentUsage(host:Host,message:unknown,location?:ClaudeTranscriptLocationSource):void {
  updateNativeHelpers(host, helpers => helpers.observe(message));
  const state=tracker(host);
  if (location!==undefined) state.setLocation(location);
  const sample=state.observe(message);if (sample) host.emit('subagent_usage',sample);
}
/** Call for every assistant frame; only frames tagged with a helper's tool call are kept. */
export function observeClaudeSubagentModel(host:Host,message:unknown):void {
  tracker(host).observeAssistant(message);
}
export function flushClaudeSubagentUsage(host:Host):void {
  updateNativeHelpers(host, helpers => helpers.finishTurn());
  for (const sample of tracker(host).flush()) deliverFinal(host,sample);
}
/** Call when the CLI process has exited, after the stopped helpers have been listed. */
export function drainClaudeSubagentUsage(host:Host):void {
  for (const sample of tracker(host).drain()) deliverFinal(host,sample);
}
