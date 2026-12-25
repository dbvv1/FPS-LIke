import { reviewedTrainingSearch } from '../../../default-route.js';
import { CAMERAS, CAPTURE_SIZE, type CameraName } from '../../../capture/cameras.js';
export { CAPTURE_SIZE };

export const RELAY_PAIR_QUERY = reviewedTrainingSearch + '&relayPilot=relay-service-v1';
export type RelayPairVariant = 'relay-a'|'relay-b';
export function relayPairQuery(variant:RelayPairVariant) {
  return RELAY_PAIR_QUERY+(variant==='relay-b'?'&relayPanels=relay-panels-v3':'');
}
export function validateRelayPairQuery(query:string,variant:RelayPairVariant) {
  if(query.includes('#')||query.includes('://'))throw new Error('Pass a query, not a URL');
  const p=new URLSearchParams(query),expected=new URLSearchParams(relayPairQuery(variant));
  for(const [key,value] of expected)if(p.getAll(key).length!==1||p.get(key)!==value)throw new Error(`Unsupported ${variant} ${key}`);
  for(const key of p.keys())if(!expected.has(key))throw new Error(`Unsupported paired query parameter ${key}`);
  return `?${p}`;
}

type Stage={state?:string};
/** Strict relay A/B accepts actual ready resources, never merely settled/fallback. */
export function relayResourceState(info:{art?:Stage&{active?:boolean;pieces?:number};materials?:Stage&{id?:string};dressing?:{id?:string};lighting?:{id?:string};pbrPipeline?:{pack?:Stage&{mapsLoaded?:number}|null;archKit?:Stage&{mergedBatches?:number;triangles?:number}|null;sky?:{hdrLoaded?:boolean;pmremActive?:boolean}|null;tacticalModels?:Stage&{operatorLoaded?:boolean;fpRifleLoaded?:boolean;fpSidearmLoaded?:boolean;beaconLoaded?:boolean}|null};relayPilot?:{state:string;panels?:{state:string;panels?:string;instances?:number}}},skySettled:boolean,variant:RelayPairVariant):'loading'|'ready' {
  if(info.dressing?.id!=='courtyard-dressing-v1'||info.lighting?.id!=='courtyard-light-v1'||info.materials?.id!=='ai-courtyard-full-v1')throw new Error('Relay capture required presentation path unavailable');
  const pipe=info.pbrPipeline;
  const stages=[['art',info.art],['materials',info.materials],['pack',pipe?.pack],['archKit',pipe?.archKit],['tacticalModels',pipe?.tacticalModels]] as const;
  let loading=false;
  for(const [name,stage] of stages){
    if(!stage||!['idle','loading','ready'].includes(stage.state??''))throw new Error(`Relay capture ${name} unavailable`);
    if(stage.state!=='ready')loading=true;
  }
  if(!pipe?.sky)throw new Error('Relay capture sky unavailable');
  if(!skySettled)loading=true;
  else if(!pipe.sky.hdrLoaded||!pipe.sky.pmremActive)throw new Error('Relay capture HDR/PMREM unavailable');
  if(info.art?.state==='ready'&&info.art.pieces!==3)throw new Error('Relay capture art incomplete');
  if(pipe.pack?.state==='ready'&&pipe.pack.mapsLoaded!==14)throw new Error('Relay capture PBR maps incomplete');
  if(pipe.archKit?.state==='ready'&&(!(Number(pipe.archKit.mergedBatches)>0)||!(Number(pipe.archKit.triangles)>0)))throw new Error('Relay capture architecture incomplete');
  const models=pipe.tacticalModels;
  if(models?.state==='ready'&&(!models.operatorLoaded||!models.fpRifleLoaded||!models.fpSidearmLoaded||!models.beaconLoaded))throw new Error('Relay capture tactical models incomplete');
  const relay=info.relayPilot;
  if(!relay||!['standby','active'].includes(relay.state))throw new Error('Relay capture station unavailable');
  if(variant==='relay-a'){
    if(relay.panels!==undefined)throw new Error('Relay capture A must retain procedural panels');
  }else{
    const panels=relay.panels;
    if(!panels||!['idle','loading','ready'].includes(panels.state))throw new Error('Relay capture GLB unavailable');
    if(panels.state!=='ready')loading=true;
    else if(panels.panels!=='glb'||panels.instances!==2)throw new Error('Relay capture GLB incomplete');
  }
  return loading?'loading':'ready';
}
/** compileAsync completion alone is not link success. Verify live programs and a real draw. */
export function relayDrawEvidence(gl:WebGL2RenderingContext,programs:readonly {program:unknown}[]|null,calls:number,shaderFailed:boolean) {
  gl.finish();
  if(gl.isContextLost()||shaderFailed)throw new Error('Relay capture shader/context failure');
  if(!programs?.length||programs.some(p=>!p.program||gl.getProgramParameter(p.program as WebGLProgram,gl.LINK_STATUS)!==true))throw new Error('Relay capture shader link failed');
  if(gl.getError()!==gl.NO_ERROR)throw new Error('Relay capture WebGL error');
  if(!Number.isFinite(calls)||calls<=0)throw new Error('Relay capture no draw calls');
  return {linkedPrograms:programs.length,drawCalls:calls};
}

/** Explicit current offline route, never the legacy 1v1 shot client. */
export function qualityCaptureOptions(search: string) {
  const p = new URLSearchParams(search), names = p.getAll('qualityCapture');
  if (!names.length) return null;
  if (names.length !== 1 || !Object.hasOwn(CAMERAS, names[0]!)) throw new Error('Unknown or duplicate qualityCapture camera');
  for (const [key, value] of Object.entries({ gameplay: 'offline-training-v1', match: 'complete-v1', squads: 'offline-v1', environment: 'courtyard-v1', art: 'standards-v1' })) {
    if (p.getAll(key).length !== 1 || p.get(key) !== value) throw new Error(`qualityCapture requires ${key}=${value}`);
  }
  for (const key of ['shot', 'artCapture', 'contentSet', 'seed', 't', 'frames', 'input', 'feel', 'smoke']) if (p.has(key)) throw new Error(`qualityCapture has a fixed replay; unsupported ${key}`);
  const name = names[0] as CameraName, preset = CAMERAS[name];
  let relay:RelayPairVariant|undefined;
  if(p.has('relayPilot')||p.has('relayPanels')){
    if(name!=='courtyard-gap')throw new Error('Relay pair uses fixed courtyard-gap camera');
    relay=p.has('relayPanels')?'relay-b':'relay-a';p.delete('qualityCapture');validateRelayPairQuery(`?${p}`,relay);
  }
  return { name, camera: preset.kind === 'player' ? undefined : structuredClone(preset), viewport: CAPTURE_SIZE, ...(relay?{relay}:{}) };
}
