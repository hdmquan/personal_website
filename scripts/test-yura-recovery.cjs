// Fault injection against the production transport functions, with a deterministic media element.
const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const source = fs.readFileSync('src/assets/js/player.js', 'utf8');
function section(start, end) {
  const a=source.indexOf(start), b=source.indexOf(end,a);
  assert(a>=0 && b>a, 'production function boundaries exist');
  return source.slice(a,b);
}
let plays=0, loads=0, advances=0, timer=0, now=20000;
const timers=new Map(), events=[];
const c={
  audio:{src:'test.mp3',paused:true,ended:false,currentTime:87,readyState:2,error:null,seeking:false,
    play(){plays++;this.paused=false;return Promise.resolve();},
    load(){loads++;this.error=null;this.paused=true;}, pause(){this.paused=true;}},
  navigator:{onLine:true,audioSession:{state:'active'}}, document:{hidden:false},
  shouldUseLocalCopy:()=>false, isBlobSrc:()=>false, recoverViaLocalCache:()=>false,
  queue:[{}], qi:0, wantPlay:true, interrupted:false, sourceLoading:false, playbackState:'paused',
  playGeneration:0, playAttempt:null, playAttemptTimer:null, playRetry:null, playFailures:0,
  stallRecoveries:0, lastReloadAt:0, pendingSeek:null, lastCT:87, lastCTAt:0, seeking:false,
  setTimeout(fn){timers.set(++timer,fn);return timer;}, clearTimeout(id){timers.delete(id);},
  setInterval(fn){c.watchdog=fn;}, window:{addEventListener(){}},
  Date:{now:()=>now}, Promise,
  recordPlayback(e){events.push(e);}, setPlaybackState(s){c.playbackState=s;},
  activateOSAudio(){}, reassertMediaSession(){}, saveNowPlaying(){}, toast(){},
  handleEnd(){advances++;}
};
vm.createContext(c);
vm.runInContext(section('  function clearPlayRetry()', '  // Local, bounded diagnostics'),c);
vm.runInContext(section('  function cancelPlayAttempt()', '  function beginScrobbleCycle()'),c);
vm.runInContext(section('  function requestPlayback(', '  function loadCurrent('),c);
vm.runInContext(section('  function resumePlayback(', "  npPlay.addEventListener"),c);
const watchdog=section('  setInterval(() => {\n    if (!wantPlay', '  function setPct(');
vm.runInContext(watchdog,c);
async function run(){
  c.markInterrupted();
  assert.equal(c.playbackState,'interrupted');
  c.document.hidden=true;
  for(let i=0;i<30;i++) c.watchdog();
  assert.equal(plays,0,'interruption does not fight background audio focus');
  assert.equal(loads,0,'interruption does not reload the resource');
  assert.equal(c.wantPlay,true,'interruption retains listener intent');
  c.document.hidden=false;c.navigator.audioSession.state='interrupted';c.resumePlayback();await Promise.resolve();
  assert.equal(plays,1,'explicit resume makes a fresh play request');
  assert.equal(loads,0,'normal resume reuses the buffered media');
  c.navigator.audioSession.state='active';
  assert.equal(c.audio.currentTime,87);
  c.pausePlayback();
  assert.equal(c.wantPlay,false,'user pause cancels automatic resume');
  c.watchdog();assert.equal(plays,1);

  c.audio.error={code:2};c.playbackState='failed';c.resumePlayback();
  assert.equal(loads,1,'retry reloads a failed media resource');
  assert.equal(c.pendingSeek,87,'retry preserves position');
  assert.equal(plays,2,'reload initiates playback without waiting for a polling interval');

  c.audio.paused=true;c.playAttempt=new Promise(()=>{});c.playbackState='interrupted';
  c.resumePlayback();assert.equal(plays,3,'a hung promise cannot block explicit play');
  c.pausePlayback();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(c.wantPlay,false,'late promise resolution does not undo user pause');

  c.sourceLoading=false;c.interrupted=false;c.wantPlay=true;c.audio.paused=false;
  c.audio.currentTime=199.9;c.audio.duration=200;c.audio.ended=false;c.lastCT=199.9;c.lastCTAt=0;
  c.watchdog();assert.equal(advances,0,'near-end stall never advances the queue');
  assert.equal(loads,2,'stalled media is repaired on the same track');
  c.sourceLoading=false;c.lastCTAt=0;c.audio.ended=true;c.watchdog();
  assert.equal(advances,1,'confirmed completion advances');

  // Repeated stalls must never clear wantPlay and must stop hammering reloads after 2 per streak.
  c.clearPlayRetry();timers.clear();c.stallRecoveries=0;c.lastReloadAt=0;
  const loadsBeforeStorms=loads;
  for(let i=0;i<10;i++){
    now+=16000;
    c.sourceLoading=false;c.playAttempt=null;c.interrupted=false;c.wantPlay=true;
    c.audio.error=null;c.audio.ended=false;c.audio.paused=false;c.audio.currentTime=50;c.lastCT=50;c.lastCTAt=now-16000;
    c.watchdog();
  }
  assert.equal(c.wantPlay,true,'watchdog never abandons playback intent on repeated stalls');
  assert.equal(loads-loadsBeforeStorms,2,'watchdog bounds reloads to two per stall streak, then backs off');

  // A paused stall with playback intent calls play() directly without tearing down the resource.
  c.clearPlayRetry();timers.clear();c.playAttempt=null;c.sourceLoading=false;c.interrupted=false;c.wantPlay=true;
  c.audio.error=null;c.audio.ended=false;c.audio.paused=true;c.audio.currentTime=10;c.lastCT=10;c.lastCTAt=now-20000;now+=20000;c.lastCTAt=now-20000;
  const loadsBeforePause=loads, playsBeforePause=plays;
  c.watchdog();
  assert.equal(loads,loadsBeforePause,'paused stall never reloads the source');
  assert.equal(plays,playsBeforePause+1,'paused stall requests play() directly');
  await new Promise(r=>setImmediate(r));

  // The 12s play-attempt timeout must ignore audio that is already playing at readyState 2.
  c.pausePlayback();timers.clear();c.playRetry=null;c.playFailures=0;c.wantPlay=true;c.interrupted=false;c.audio.error=null;
  const realPlay=c.audio.play;
  c.audio.play=function(){plays++;this.paused=false;return new Promise(()=>{});};
  c.resumePlayback(true);
  const timerIds=[...timers.keys()];
  c.audio.paused=false;c.audio.readyState=2;
  timers.get(timerIds[timerIds.length-1])();
  assert.equal(c.playRetry,null,'playing media at readyState 2 is not treated as a hung play()');
  c.audio.play=realPlay;

  // Sub-second positions are not pinned via pendingSeek on a reload repair.
  c.pausePlayback();c.pendingSeek=null;c.audio.currentTime=0.04;c.audio.error={code:3};c.playbackState='failed';
  c.resumePlayback();
  assert.equal(c.pendingSeek,null,'sub-second restart plays from 0 cleanly instead of seeking to a microsecond');
  c.pausePlayback();

  console.log('Interruption, explicit retry, hung-promise and stall recovery checks passed');
}
run().catch(error=>{console.error(error);process.exitCode=1;});
