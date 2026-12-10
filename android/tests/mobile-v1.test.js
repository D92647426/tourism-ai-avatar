const assert = require('node:assert/strict');
const {readFileSync, existsSync} = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const assets = path.resolve(__dirname,'../campus-web');
function load(script, window = {}) {
    vm.runInNewContext(readFileSync(path.join(assets,'js',script),'utf8'),
        {window,setTimeout,clearTimeout,AbortController});
    return window;
}
function json(file) { return JSON.parse(readFileSync(path.join(assets,file),'utf8')); }
function reply(bridge, id, status, data) {
    bridge.onmessage({data:JSON.stringify({id,status,data,code:data.code})});
}

test('native bridge speaks V1 paths and only sends a question and optional published point', async () => {
    const seen = [];
    const bridge = {postMessage(raw) {
        const request = JSON.parse(raw); seen.push(request);
        if (request.path === '/healthz') reply(this,request.id,200,{status:'ok'});
        else if (request.path.endsWith('/narration')) reply(this,request.id,200,
            {point_id:'demo-pavilion',title:'展亭',text:'沿入口继续走。',audio_url:null,motion:'speak'});
        else if (request.path.endsWith('/points')) reply(this,request.id,200,{items:[{id:'demo-pavilion',name:'展亭'}]});
        else if (request.body.point_id) reply(this,request.id,404,{code:'POINT_NOT_FOUND'});
        else reply(this,request.id,200,{status:'answered',reply:'直行。',sources:[{document_id:'d1',title:'路线',excerpt:'入口直行。'}]});
    }};
    const service = load('campus-mobile.js').CampusMobile.create(bridge);
    assert.equal(await service.status(),true);
    assert.equal((await service.points())[0].id,'demo-pavilion');
    assert.equal((await service.narration('demo-pavilion')).title,'展亭');
    assert.equal((await service.ask('怎么走？','demo-pavilion')).sources[0].title,'路线');
    assert.deepEqual(seen.map(r => [r.path,r.body]),[
        ['/healthz',null], ['/api/v1/mobile/points',null], ['/api/v1/mobile/points/demo-pavilion/narration',null],
        ['/api/v1/mobile/chat',{message:'怎么走？',point_id:'demo-pavilion'}],
        ['/api/v1/mobile/chat',{message:'怎么走？'}]
    ]);
    service.destroy();
});

test('published narration fetches only the point WAV, not an untrusted URL or device TTS', async () => {
    const sample=Buffer.alloc(48); sample.write('RIFF'); sample.write('WAVE',8);
    const paths=[];
    let wav=sample.toString('base64');
    const bridge={postMessage(raw) {
        const request=JSON.parse(raw); paths.push(request);
        reply(this,request.id,200,{wav});
    }};
    const service=load('campus-mobile.js',{atob,Blob}).CampusMobile.create(bridge);
    assert.equal((await service.narrationWav('demo-pavilion')).size,48);
    await assert.rejects(service.narrationWav('https://example.test/wav'),{code:'INVALID_POINT'});
    wav=Buffer.alloc(48).toString('base64');
    await assert.rejects(service.narrationWav('demo-pavilion'),{code:'INVALID_NARRATION_AUDIO'});
    const stop=new AbortController(); stop.abort();
    await assert.rejects(service.narrationWav('demo-pavilion',stop.signal),{code:'CAMPUS_REQUEST_ABORTED'});
    assert.deepEqual(paths.map(r=>[r.path,r.body]),[
        ['/api/v1/mobile/points/demo-pavilion/narration/audio',null],
        ['/api/v1/mobile/points/demo-pavilion/narration/audio',null]
    ]);
    service.destroy();
});

test('an answered response requires evidence, refusal and no-answer are separate results', async () => {
    let result = {status:'answered',reply:'无依据回答',sources:[]};
    const bridge = {postMessage(raw) { reply(this,JSON.parse(raw).id,200,result); }};
    const service = load('campus-mobile.js').CampusMobile.create(bridge);
    await assert.rejects(service.ask('请问入口在哪？'),{code:'INVALID_CAMPUS_RESPONSE'});
    for (const status of ['out_of_scope','no_answer']) {
        result = {status,reply:'请咨询服务台。',sources:[]};
        assert.equal((await service.ask('请问入口在哪？')).status,status);
    }
    service.destroy();
});

test('no native service stays offline and cancelled requests discard late responses', async () => {
    const offline = load('campus-mobile.js',{location:{origin:'https://appassets.androidplatform.net'}}).CampusMobile.create();
    assert.equal(await offline.status(),false);
    let raw;
    const bridge = {postMessage(data) { raw = data; }};
    const service = load('campus-mobile.js').CampusMobile.create(bridge);
    const ctrl = new AbortController();
    const pending = service.ask('请问这里开放吗？',null,ctrl.signal);
    ctrl.abort();
    await assert.rejects(pending,{code:'CAMPUS_REQUEST_ABORTED'});
    reply(bridge,JSON.parse(raw).id,200,{status:'no_answer',reply:'暂不确定。',sources:[]});
    service.destroy();
});

test('two distinct accurate fixes confirm an entry and two outside fixes confirm leaving', async () => {
    let time = 1700000000000, result = {status:'matched',point_id:'demo-pavilion'}, requested = [], changed = [];
    const guide = load('campus-server-guide.js').CampusServerGuide.create({active:() => true,now:() => time,
        match:async fix => { requested.push(JSON.parse(JSON.stringify(fix))); return result; },onChange:point => changed.push(point)});
    const fix = (accuracy = 12, simulated = false) => ({simulated,
        position:{timestamp:time,latitude:39.8754,longitude:116.4753,source:'geolocation',accuracy}});
    await guide.update(fix());
    await guide.update(fix());
    assert.deepEqual(changed,[]);
    time += 1000; await guide.update(fix());
    assert.deepEqual(changed,['demo-pavilion']);
    time += 1000; await guide.update(fix(90));
    time += 1000; await guide.update(fix(12,true));
    assert.equal(guide.current(),'demo-pavilion');
    assert.equal(requested.length,2);
    assert.deepEqual(requested[0],{latitude:39.8754,longitude:116.4753,coordinate_system:'WGS84',accuracy_m:12});
    result = {status:'outside',point_id:null};
    time += 1000; await guide.update(fix());
    assert.equal(guide.current(),'demo-pavilion');
    time += 1000; await guide.update(fix());
    assert.deepEqual(changed,['demo-pavilion',null]);
});

test('an inaccurate match or a backgrounded request cannot confirm an old geofence', async () => {
    let time = 1700000000000, active = true, matched, changed = [];
    const guide = load('campus-server-guide.js').CampusServerGuide.create({active:() => active,now:() => time,
        match:() => new Promise(resolve => { matched = resolve; }),onChange:id => changed.push(id)});
    const sample = () => ({position:{source:'geolocation',timestamp:time++,accuracy:9,latitude:39.8,longitude:116.4}});
    const first = guide.update(sample());
    matched({status:'matched',point_id:'first'}); await first;
    const second = guide.update(sample());
    matched({status:'inaccurate',point_id:null}); await second;
    const third = guide.update(sample());
    matched({status:'matched',point_id:'first'}); await third;
    const pending = guide.update(sample());
    active = false; guide.suspend();
    matched({status:'matched',point_id:'first'}); await pending;
    assert.deepEqual(changed,[]);
});

test('bundled simulations pick the role narrative, defer speech while busy and remain quiet in the library', () => {
    const catalog = json('offline/campus/catalog.json'), presets = json('media/campus/arrival-narration.json');
    const references = json('media/campus/campus-map-points.json');
    const time = new Date('2026-12-07T04:00:00Z');
    let card, spoken = [], busy = true;
    const guide = load('campus-arrival.js').CampusArrivalGuide.create({catalog,document:presets,references,
        show:item => { card = item; },isVisible:() => true,canPlay:() => !busy,play:text => spoken.push(text)});
    const simulated = id => ({simulated:true,campusId:'pingleyuan',time:time.toISOString(),
        position:{placeId:id,timestamp:time.getTime(),source:'simulated'}});
    guide.setProfile('visitor');
    guide.update(simulated('pingleyuan-fourth-teaching'));
    assert.equal(card.role,'访客');
    assert.match(card.text,/入楼参观/);
    assert.deepEqual(spoken,[]);
    busy = false; guide.update(simulated('pingleyuan-fourth-teaching'));
    guide.update(simulated('pingleyuan-fourth-teaching'));
    assert.equal(spoken.length,1);
    const library = references.points.find(point => point.placeId === 'pingleyuan-library');
    const sample = simulated();
    sample.position = {...sample.position,latitude:library.latitude,longitude:library.longitude,accuracy:20};
    guide.update(sample);
    assert.equal(card.quiet,true);
    assert.equal(guide.quiet(),true);
    guide.replay();
    assert.equal(spoken.length,1);
    guide.dismiss();
    assert.equal(guide.quiet(),true);
    guide.update({...sample,position:{source:'simulated',outside:true,timestamp:time.getTime()}});
    assert.equal(card,null);
    assert.equal(guide.quiet(),false);
});

test('every static entry asset and attributed library used by campus.html ships with the Android bundle', () => {
    const html = readFileSync(path.join(assets,'campus.html'),'utf8');
    for (const [,url] of html.matchAll(/(?:src|href)="(\/[^"]+)"/g)) {
        assert.ok(existsSync(path.join(assets,url.slice(1))),url);
    }
    for (const file of ['vendor/ruic2d/LICENSE-RuiC-2D.txt','vendor/leaflet/LICENSE',
        'media/campus/pingleyuan-features.geojson','media/campus/yanxiaobei-v8/overalls/source.png']) {
        assert.ok(existsSync(path.join(assets,file)),file);
    }
});

test('connection diagnosis separates health from chat and distinguishes wrong endpoints, native WebView and timeout', async () => {
    const calls = [];
    const bridge = {postMessage(raw) {
        const req = JSON.parse(raw); calls.push(req.path);
        if (calls.length === 1) reply(this,req.id,200,{status:'ok'});
        else reply(this,req.id,404,{code:'NOT_FOUND'});
    }};
    const mobile = load('campus-mobile.js').CampusMobile;
    const service = mobile.create(bridge);
    assert.equal((await service.checkConnection()).ready,true);
    const wrong = await service.checkConnection();
    assert.equal(wrong.ready,false);
    assert.equal(wrong.status,404);
    assert.match(mobile.connectionHint(wrong),/不是预期的校园服务/);
    assert.deepEqual(calls,['/healthz','/healthz']);
    service.destroy();
    const embed = load('campus-mobile.js',{location:{origin:'https://appassets.androidplatform.net'}}).CampusMobile;
    assert.equal((await embed.create().checkConnection()).reason,'CAMPUS_BRIDGE_UNAVAILABLE');
    const timers = [];
    const window = {};
    vm.runInNewContext(readFileSync(path.join(assets,'js','campus-mobile.js'),'utf8'),
        {window,AbortController,clearTimeout, setTimeout(callback,delay) { timers.push([callback,delay]); return 1; }});
    const slow = window.CampusMobile.create({postMessage() {}});
    const pending = slow.checkConnection();
    assert.equal(timers[0][1],6000);
    timers[0][0]();
    const timeout = await pending;
    assert.equal(timeout.reason,'CAMPUS_SERVICE_TIMEOUT');
    assert.match(mobile.connectionHint(timeout),/检测超时/);
    slow.destroy();
});

test('browser transport keeps structured MOB-04 failures and validates source IDs', async () => {
    let state = 0;
    const responses = [
        {ok:true,status:200,json:async () => ({status:'ok'})},
        {ok:false,status:503,json:async () => ({code:'CHAT_UNAVAILABLE'})},
        {ok:true,status:200,json:async () => ({status:'answered',reply:'回答',sources:[{title:'标题',excerpt:'证据'}]})},
        {ok:true,status:200,json:async () => ({status:'answered',reply:'回答',sources:[{document_id:'library1',title:'标题',excerpt:'证据'}]})}
    ];
    const mobile = load('campus-mobile.js',{location:{origin:'http://127.0.0.1'},fetch:async (route,options) => {
        if (state) {
            assert.equal(route,'/api/v1/mobile/chat');
            assert.deepEqual(JSON.parse(options.body),{message:'图书馆在哪里？'});
        }
        return responses[state++];
    }}).CampusMobile;
    const service = mobile.create();
    assert.equal((await service.checkConnection()).ready,true);
    await assert.rejects(service.ask('图书馆在哪里？'),failure => {
        assert.equal(failure.code,'CHAT_UNAVAILABLE');
        assert.match(mobile.questionFailureHint(failure),/知识库或模型暂不可用/);
        return true;
    });
    await assert.rejects(service.ask('图书馆在哪里？'),{code:'INVALID_CAMPUS_RESPONSE'});
    assert.equal((await service.ask('图书馆在哪里？')).sources[0].document_id,'library1');
    service.destroy();
});

test('server narration plays WAV without system synthesis and stop ignores late audio', async () => {
    const elements = new Map(), listeners = new Map(), played = [], revoked = [];
    const mk = () => ({textContent:'',classList:{toggle(){},remove(){}},setAttribute(){},
        addEventListener(name,handler){ if(name==='click') listeners.set(this,handler); },
        replaceChildren(){},appendChild(){}});
    const document = {hidden:false,addEventListener(){},createElement:mk,
        getElementById(id){ if(!elements.has(id))elements.set(id,mk()); return elements.get(id); }};
    const window = {URL:{createObjectURL:()=> 'blob:point',revokeObjectURL:url=>revoked.push(url)},
        Audio: class { async play(){played.push(this.src); this.onplaying();} pause(){} removeAttribute(){} load(){} }};
    const GuideSpeech={create:()=>({stop(){},setActivity(){},getState:()=>({status:'idle'}),
        speak(){throw Error('device synthesis must not be used for online narration');}})};
    const GuideVoiceSettings={normalize:()=>({volume:1}),chinese:()=>[]};
    vm.runInNewContext(readFileSync(path.join(assets,'js','campus-voice.js'),'utf8'),
        {window,document,GuideVoiceSettings,GuideSpeech,AbortController,setTimeout,clearTimeout});
    const v=window.CampusVoice.create({onActivity(){},get:async()=>({})});
    await v.ready;
    let resolve;
    const first=v.playWav(()=>new Promise(r=>{resolve=r;}));
    v.stop();
    resolve(new Blob(['old']));
    await first;
    assert.deepEqual(played,[]);
    const status=[];
    await v.playWav(async()=>new Blob(['current']),msg=>status.push(msg));
    assert.deepEqual(played,['blob:point']);
    assert.equal(v.busy(),true);
    listeners.get(elements.get('soundToggle'))();
    assert.equal(v.busy(),false);
    assert.deepEqual(revoked,['blob:point']);
    assert.ok(status.some(msg=>msg.includes('服务端讲解')));
});

test('left corner opens test tools on three taps within 900 ms, not on slow or double taps', () => {
    let time=0, opened=0;
    const popup=load('campus-test-panel.js').CampusTestPanel.counter(()=>opened++,{now:()=>time});
    for(const ms of [0,180]) {time=ms; popup.tap();}
    assert.equal(opened,0);
    time=300; popup.tap(); assert.equal(opened,1);
    for(const ms of [1000,1650,2000]) {time=ms; popup.tap();}
    assert.equal(opened,1);
    time=2090; popup.tap(); assert.equal(opened,1); time=2200; popup.tap(); assert.equal(opened,2);
    popup.reset(); time=2300; popup.tap(); assert.equal(opened,2);
});
test('test-only controls are in a closed dialog, while main guide and chat remain available', () => {
    const html=readFileSync(path.join(assets,'campus.html'),'utf8');
    const dialog=html.match(/<dialog id="testPanel"[^>]*>[\s\S]+?<\/dialog>/)[0];
    assert.doesNotMatch(dialog.split('>')[0],/\bopen\b/);
    for(const id of ['reloadContext','openLocationLab','demoToggle','demoPanel','arrivalAudience','appConnection','weatherDetails']) {
        assert.ok(dialog.includes('id="'+id+'"'),id);
        assert.ok(!html.replace(dialog,'').includes('id="'+id+'"'),id);
    }
    for(const id of ['testCorner','campusInput','sendMessage','arrivalToggle','publishedControls','arrivalCard','soundToggle','appearanceToggle']) {
        assert.ok(html.replace(dialog,'').includes('id="'+id+'"'),id);
    }
    assert.match(html,/<section id="simulationControls"[^>]*\bhidden\b/);
});
