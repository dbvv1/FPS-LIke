import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PNG } from 'pngjs';
import { loadRelayPanels, RELAY_PANELS_URL } from '../../src/candidates/offline-training-v1/render/relay-panel-assets.js';
const bytes=await readFile(new URL('../../assets/environment/relay-panels-v3/relay-panels-v3.glb',import.meta.url));
export async function parsedAsset(){
  // Real binary GLTFLoader parse + real embedded PNG decode. Node-only image
  // shim is not a browser or GPU render; track close on the decoded image owner.
  const nativeFetch=globalThis.fetch; const self=Object.getOwnPropertyDescriptor(globalThis,'self');const bitmap=Object.getOwnPropertyDescriptor(globalThis,'createImageBitmap');let closed=0, fetched=0;
  Object.defineProperty(globalThis,'self',{configurable:true,value:globalThis});
  Object.defineProperty(globalThis,'createImageBitmap',{configurable:true,value:async(blob:Blob)=>{const png=PNG.sync.read(Buffer.from(await blob.arrayBuffer()));return {width:png.width,height:png.height,close(){closed++;}};}});
  globalThis.fetch=async(input,init)=>{if(String(input)===RELAY_PANELS_URL){fetched++;return new Response(bytes);}assert.match(String(input),/^blob:/);return nativeFetch(input,init);};
  try{const obj=await loadRelayPanels(new AbortController().signal);assert.equal(fetched,1);return {obj,closed:()=>closed};}
  finally{globalThis.fetch=nativeFetch;if(self)Object.defineProperty(globalThis,'self',self);else Reflect.deleteProperty(globalThis,'self');if(bitmap)Object.defineProperty(globalThis,'createImageBitmap',bitmap);else Reflect.deleteProperty(globalThis,'createImageBitmap');}
}
