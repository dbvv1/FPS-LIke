import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { repeatCheck, patchFrozenRunner, frozenLaunchArgs } from '../tools/capture-relay-collect-strict.mjs';

const hash = b => createHash('sha256').update(b).digest('hex');
const frame = () => Buffer.alloc(1280 * 720 * 4, 0);
function capture(file, rgba, extras = {}) {
  return { comparable: { stateHash: 'fixture' }, metadata: { renderInfo: { state: 'ready' }, relayCapture: { environmentBound: true } },
    file, rgba, rgbaSha256: hash(rgba), ...extras };
}
function change(rgba, x, y, c, value = 1) { rgba[4*(y*1280+x)+c] = value; }
test('pinned original is reused, instrumented source parses; tampering fails', () => {
  const original = execFileSync('git', ['show','7b7065bb935f9261a41e3b0d45f7988eb50d362d:tools/capture-quality-pair.mjs'], {encoding:'utf8'});
  assert.throws(() => patchFrozenRunner(original+'\n', {}), /pinned blob/);
  const code = patchFrozenRunner(original, { mode:'test' });
  assert.match(code, /function repeatCheck\(/);
  assert.match(code, /validateQualityShot\(meta, shot, variant, renderer\)/);
  assert.match(code, /Paired simulation\/camera\/renderer differs/);
  assert.match(code, /Strict repeat failed/);
  assert.equal(spawnSync(process.execPath,['--input-type=module','--check'],{input:code,encoding:'utf8'}).status,0);
});
test('exact repeat passes, 29 tiny RGB changes are evidence but still strict mismatch', () => {
  const report={repeatChecks:[]}, a=capture('A1',frame()), b=frame();
  repeatCheck(a,capture('A2',frame()),report);
  assert.equal(report.repeatChecks[0].exact,true);
  const coords=[[315,458],...Array.from({length:27},(_,i)=>[318+4*i,461+3*i]),[431,561]];
  coords.forEach(([x,y],i)=>{change(b,x,y,0);if(i<8)change(b,x,y,1);});
  repeatCheck(a,capture('A2',b),report);
  const r=report.repeatChecks[1];
  assert.deepEqual([r.exact,r.changedPixels,r.sumAbsRGBA,r.maxAbsChannel,r.roiChanged,r.alphaChanged],[false,29,37,1,0,0]);
  assert.deepEqual(r.bbox,{minX:315,minY:458,maxX:431,maxY:561});
});
test('protected ROI, alpha, complete metadata and simulation changes stop', () => {
  const report={repeatChecks:[]}, a=capture('A1',frame());
  const roi=frame();change(roi,500,395,0);
  assert.throws(()=>repeatCheck(a,capture('A2',roi),report),/ROI differs/);
  const alpha=frame();change(alpha,315,458,3);
  assert.throws(()=>repeatCheck(a,capture('A2',alpha),report),/alpha differs/);
  assert.throws(()=>repeatCheck(a,capture('A2',frame(),{metadata:{renderInfo:{state:'fallback'}}}),report),/metadata differs/);
  assert.throws(()=>repeatCheck(a,capture('A2',frame(),{comparable:{stateHash:'other'}}),report),/simulation/);
});
test('large RGB differences never qualify as exact, even when evidence collection continues', () => {
  const report={repeatChecks:[]}, b=frame();b.fill(255,0,1280*4); // no ROI but alpha changes
  for(let i=3;i<1280*4;i+=4)b[i]=0;
  repeatCheck(capture('A1',frame()),capture('A2',b),report);
  assert.equal(report.repeatChecks[0].exact,false);assert.equal(report.repeatChecks[0].changedPixels,1280);assert.equal(report.repeatChecks[0].maxAbsChannel,255);
});
test('frozen child preserves tsx loader, pinned capture flags and argv order', () => {
  const code = "console.log('fixture only')";
  assert.deepEqual(frozenLaunchArgs(code, 'output fixture'), [
    '--import','tsx','--input-type=module','--eval',code,'--','--sha',
    '7b7065bb935f9261a41e3b0d45f7988eb50d362d','--pair','relay-panels','--renderer','gpu','--out','output fixture'
  ]);
});
