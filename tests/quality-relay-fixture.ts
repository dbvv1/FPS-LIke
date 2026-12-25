/** Metadata fixtures model capture gates, not evidence of a rendered browser frame. */
export function relayInfo(variant:'relay-a'|'relay-b') {
  return {art:{state:'ready',pieces:3,active:true},materials:{id:'ai-courtyard-full-v1',state:'ready'},lighting:{id:'courtyard-light-v1'},dressing:{id:'courtyard-dressing-v1',active:true},pbrPipeline:{pack:{state:'ready',mapsLoaded:14},archKit:{state:'ready',mergedBatches:6,triangles:100},sky:{hdrLoaded:true,pmremActive:true},tacticalModels:{state:'ready',operatorLoaded:true,fpRifleLoaded:true,fpSidearmLoaded:true,beaconLoaded:true}},relayPilot:{state:'standby',...(variant==='relay-b'?{panels:{state:'ready',panels:'glb',instances:2}}:{})}};
}
