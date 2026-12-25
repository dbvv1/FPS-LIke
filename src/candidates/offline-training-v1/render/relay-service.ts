import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { MAP } from '../content/map.js';
import { RelayPanelAssets, RELAY_PANELS_ID, type RelayPanelLoad } from './relay-panel-assets.js';

export const RELAY_PILOT_ID = 'relay-service-v1';
export function relayPilotEnabled(search: string) {
  const p = new URLSearchParams(search);
  const exact = (key: string, value: string) => p.getAll(key).length === 1 && p.get(key) === value;
  return exact('relayPilot', RELAY_PILOT_ID) && exact('gameplay', 'offline-training-v1')
    && exact('environment', 'courtyard-v1') && exact('dressing', 'courtyard-dressing-v1');
}

export function relayPanelsEnabled(search: string) {
  const p=new URLSearchParams(search);
  return relayPilotEnabled(search) && p.getAll('relayPanels').length===1 && p.get('relayPanels')===RELAY_PANELS_ID;
}

type Tracker = {
  geometry: (g: THREE.BufferGeometry) => void;
  material: (m: THREE.Material) => void;
  texture: (t: THREE.Texture) => void;
};

/** Original cosmetic station panels. Nothing enters simulation, nav, or collision.
 * The site-cover remains the only physical obstacle; panels are flush trim on its
 * existing faces, the inlaid guides are under 5 cm high. No new aiming occluders.
 */
export function buildRelayStation(track: Tracker, panels?: { changed:()=>void; load?:RelayPanelLoad; timeoutMs?:number }) {
  const root = new THREE.Group();
  root.name = 'relay-service-v1';
  const geo: THREE.BufferGeometry[] = [];
  const mats: THREE.Material[] = [];
  const tex: THREE.Texture[] = [];
  const pieces = new Map<THREE.Material, THREE.BufferGeometry[]>();
  const panelPieces = new Map<THREE.Material, THREE.BufferGeometry[]>();
  const fallbackPanels: THREE.Mesh[] = [];
  let panelSurface = false;
  const keep = <T extends THREE.Material>(m: T) => { mats.push(m); m.userData.standardDepthSafe=true; return m; };
  const hull = keep(new THREE.MeshStandardMaterial({ color: 0x414a4c, roughness: .64, metalness: .35 }));
  hull.userData.pbrRole = 'shutter'; // authored metal normal/ORM from the existing courtyard pack
  const bezel = keep(new THREE.MeshStandardMaterial({ color: 0x222b2e, roughness: .72, metalness: .23 }));
  const edge = keep(new THREE.MeshStandardMaterial({ color: 0xa6aa9d, roughness: .57, metalness: .3 }));
  const stencil = keep(new THREE.MeshStandardMaterial({ color: 0xbcbcab, roughness: .9, metalness: 0 }));
  const signal = keep(new THREE.MeshBasicMaterial({ color: 0xe6e5ca, toneMapped: false, side: THREE.DoubleSide }));
  const warning = keep(new THREE.MeshBasicMaterial({ color: 0xffad62, toneMapped: false, side: THREE.DoubleSide }));
  const statusNodes = new Map<THREE.Material, THREE.Mesh>();
  let planted = false;

  const push = (g: THREE.BufferGeometry, m: THREE.Material, x: number, y: number, z: number, yaw = 0) => {
    if (yaw) g.rotateY(yaw);
    g.translate(x, y, z);
    const batch=panels && panelSurface && m!==signal && m!==warning?panelPieces:pieces;
    const list = batch.get(m) ?? [];
    list.push(g); batch.set(m, list);
  };
  const box = (w: number, h: number, d: number, x: number, y: number, z: number, m: THREE.Material, yaw = 0) =>
    push(new THREE.BoxGeometry(w,h,d),m,x,y,z,yaw);
  const cover = MAP.walls.find(w => w.id === 'site-cover')!;
  const zCover = -cover.center.z;
  const centerZ = -MAP.site.z;
  try {
    // Two faces with the same designed hierarchy: large neutral identification,
    // bevel-like edge strips, recessed thermal grille and status light windows.
    panelSurface=true;
    for (const side of [-1, 1]) {
      const faceZ = zCover + side * cover.half.z;
      const at = (d: number) => faceZ + side * d;
      const x = (v: number) => side * v;
      box(1.98,.62,.016,0,.405,at(.009),hull);
      box(1.89,.53,.012,0,.405,at(.022),bezel);
      for (const sx of [-1,1]) {
        box(.035,.56,.018,x(sx*.945),.405,at(.026),edge);
        for (const sy of [.16,.65]) {
          const bolt = new THREE.CylinderGeometry(.024,.024,.018,8);
          bolt.rotateX(Math.PI/2); push(bolt,edge,x(sx*.865),sy,at(.036));
        }
      }
      box(1.86,.033,.014,0,.68,at(.023),edge);
      box(1.86,.033,.014,0,.13,at(.023),edge);
      // Left maintenance intake grille. Repeating profiles read as fabricated
      // equipment instead of unlit bars; keep floor collision exactly original.
      box(.48,.30,.009,x(-.594),.405,at(.032),hull);
      for (let i=0;i<6;i++) box(.41,.019,.01,x(-.594),.295+i*.044,at(.04),bezel);
      // Right lamp recess and state shapes. The horizontal standby bars turn off
      // when active; a stepped triangular marker appears, not color alone.
      box(.33,.31,.012,x(.69),.405,at(.032),hull);
      box(.26,.225,.013,x(.69),.405,at(.04),bezel);
      for (let i=0;i<3;i++) {
        box(.16,.021,.005,x(.69),.347+i*.056,at(.05),signal);
        box(.055+i*.067,.023,.005,x(.69),.452-i*.05,at(.05),warning);
      }
      // Legible bespoke stencil placard. Browser canvas only; Node preflights
      // still cover the geometry. No remote font or external asset dependency.
      if (typeof document !== 'undefined') {
        const canvas = document.createElement('canvas');
        canvas.width=512; canvas.height=256;
        const ctx=canvas.getContext('2d');
        if (!ctx) throw new Error('relay label canvas unavailable');
        ctx.fillStyle='#242e30';ctx.fillRect(0,0,512,256);
        ctx.fillStyle='#aeb3a8';ctx.fillRect(14,18,484,4);ctx.fillRect(14,234,484,4);
        ctx.fillStyle='#d7d8c8';ctx.font='bold 92px monospace';ctx.fillText('07',22,132);
        ctx.font='bold 44px monospace';ctx.fillText('RELAY',184,73);
        ctx.fillStyle='#b9c1ba';ctx.font='bold 27px monospace';ctx.fillText('SERVICE',183,112);
        ctx.fillStyle='#98a6a2';ctx.font='24px monospace';ctx.fillText('LINK // STATION',24,185);
        for(let i=0;i<18;i++) if(i%3!==1) ctx.fillRect(24+i*10,204,4,12);
        const t=new THREE.CanvasTexture(canvas); t.colorSpace=THREE.SRGBColorSpace; tex.push(t);
        const label=keep(new THREE.MeshStandardMaterial({map:t,roughness:.94,metalness:0}));
        const plane=new THREE.PlaneGeometry(.77,.385);
        push(plane,label,x(.055),.405,at(.038),side===1?0:Math.PI);
      }
    }
    panelSurface=false;
    // Exact-radius divided boundary, with a metal seat and four short light
    // sectors. Original site radius preserved; no new physical platform.
    for(let i=0;i<16;i++) {
      const theta = i*Math.PI/8+0.038;
      const arc=Math.PI/8-0.076;
      const ring=new THREE.RingGeometry(MAP.siteRadius-.105,MAP.siteRadius,8,1,theta,arc);
      ring.rotateX(-Math.PI/2);
      push(ring,stencil,MAP.site.x,.044,centerZ);
      if(i%4===0){
        const recess = new THREE.RingGeometry(MAP.siteRadius-.27,MAP.siteRadius-.13,8,1,theta,arc);
        recess.rotateX(-Math.PI/2);push(recess,bezel,MAP.site.x,.039,centerZ);
        const lamp=new THREE.RingGeometry(MAP.siteRadius-.235,MAP.siteRadius-.16,8,1,theta+.035,arc-.07);
        lamp.rotateX(-Math.PI/2);push(lamp,signal,MAP.site.x,.047,centerZ);
        const warn=new THREE.RingGeometry(MAP.siteRadius-.235,MAP.siteRadius-.16,8,1,theta+.035,arc-.07);
        warn.rotateX(-Math.PI/2);push(warn,warning,MAP.site.x,.047,centerZ);
      }
    }
    // Entry arrows end short of the radius; flush paint, not elevated obstacles.
    for(const step of [0,1]) {
      const z=centerZ+(2.25+step*.36); // approach from the central south lane
      for(const dir of [-1,1]) box(.30,.005,.045,MAP.site.x+dir*.11,.016,z,stencil,dir*.48);
      // The north edge is covered by the existing low wall. Route from either
      // flank with rotated paint chevrons, not through the wall.
      for(const side of [-1,1]) for(const dir of [-1,1]) {
        box(.30,.005,.045,MAP.site.x+side*(2.25+step*.36),.016,centerZ+dir*.11,stencil,side*Math.PI*.5+dir*.48);
      }
    }
    for(const [map,isPanel] of [[pieces,false],[panelPieces,true]] as const) for(const [material, list] of map) {
      const normalized=list.map(g=>g.index ? g.toNonIndexed() : g.clone());
      const merged=mergeGeometries(normalized);
      normalized.forEach(g=>g.dispose());
      if(!merged) throw new Error('relay geometry merge failed');
      geo.push(merged);
      const mesh=new THREE.Mesh(merged,material);
      mesh.userData.noShadow=true;
      mesh.userData.standardDepthSafe=true;
      mesh.name= 'relay-service-'+(material===signal?'standby':material===warning?'active':isPanel?'fallback-panel':'housing');
      if(isPanel)fallbackPanels.push(mesh);
      if(material===signal || material===warning)statusNodes.set(material,mesh);
      root.add(mesh);
    }
    statusNodes.get(warning)!.visible=false;
  } catch(error) {
    geo.forEach(g=>g.dispose()); mats.forEach(m=>m.dispose()); tex.forEach(t=>t.dispose());
    throw error;
  } finally {
    for(const map of [pieces,panelPieces])for(const list of map.values()) for(const g of list)g.dispose();
  }
  for(const g of geo)track.geometry(g);
  for(const m of mats)track.material(m);
  for(const t of tex)track.texture(t);
  const assets=panels?new RelayPanelAssets(root,fallbackPanels,panels.changed,panels.load,panels.timeoutMs):undefined;
  if(assets)void assets.start();
  return {
    root,
    dispose(){assets?.dispose();},
    update(active: boolean) {
      if(planted===active)return;
      planted=active;
      statusNodes.get(signal)!.visible=!planted;
      statusNodes.get(warning)!.visible=planted;
    },
    get info(){return {id:RELAY_PILOT_ID, state:planted?'active':'standby', meshes:root.children.length,...(assets?{panels:assets.info}:{})};},
  };
}
