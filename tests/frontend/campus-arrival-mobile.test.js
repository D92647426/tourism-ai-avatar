const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const resources = path.resolve(__dirname,'../../src/main/resources');
const read = file => JSON.parse(fs.readFileSync(path.join(resources,file),'utf8'));
const catalog = read('campus/catalog.json');
const presets = read('static/media/campus/arrival-narration.json');
const references = read('static/media/campus/campus-map-points.json');
const four = references.points.find(place => place.placeId === 'pingleyuan-fourth-teaching');

function load(file,options = {}) {
    const window = {location:{origin:'https://appassets.androidplatform.net'},...options};
    const context = vm.createContext({window,Date,setTimeout,clearTimeout});
    vm.runInContext(fs.readFileSync(path.join(resources,'static/js',file),'utf8'),context);
    return window;
}

test('a simulated radius provides one local reading per entry for the chosen role',() => {
    const cards = [], audio = [];
    const guide = load('campus-arrival.js').CampusArrivalGuide.create({catalog,document:presets,references,
        show:card=>cards.push(card),play:text=>audio.push(text),isVisible:()=>true,canPlay:()=>true});
    const time = 1796600000000;
    const snapshot = {simulated:true,campusId:'pingleyuan',time:new Date(time).toISOString(),
        position:{source:'simulated',timestamp:time,latitude:four.latitude,longitude:four.longitude,accuracy:15}};
    guide.setProfile('visitor');
    guide.setEnabled(true);
    guide.update(snapshot);
    guide.update(snapshot);
    assert.equal(cards.at(-1).title,'第四教学楼');
    assert.equal(cards.at(-1).role,'访客');
    assert.equal(cards.at(-1).simulated,true);
    assert.equal(audio.length,1);
    assert.match(audio[0],/入楼参观/);
    guide.setProfile('student');
    assert.equal(cards.at(-1).role,'学生');
    assert.equal(audio.length,1);
    guide.update({...snapshot,position:{...snapshot.position,latitude:39.9}});
    assert.equal(cards.at(-1),null);
    guide.update(snapshot);
    assert.match(audio.at(-1),/课表/);
    assert.equal(audio.length,2);
});

test('a busy conversation defers a fresh script and the library stays quiet',() => {
    let busy = true, visible = true, card = null;
    const played = [];
    const guide = load('campus-arrival.js').CampusArrivalGuide.create({catalog,document:presets,references,
        show:value=>{card=value;},play:value=>played.push(value),isVisible:()=>visible,canPlay:()=>!busy});
    const time = 1796600000000;
    const position = {source:'simulated',timestamp:time,placeId:'pingleyuan-moon-lake'};
    const snapshot = {simulated:true,campusId:'pingleyuan',time:new Date(time).toISOString(),position};
    guide.setEnabled(true); guide.update(snapshot);
    assert.equal(card.title,'月亮湖');
    assert.equal(played.length,0);
    busy = false; guide.update(snapshot);
    assert.equal(played.length,1);
    guide.update({...snapshot,position:{...position,placeId:'pingleyuan-library'}});
    assert.equal(card.quiet,true);
    guide.replay();
    assert.equal(played.length,1);
    visible = false; guide.update(snapshot);
    assert.equal(card,null);
});

test('unverified map points never claim real arrival and ambiguous data stays silent',() => {
    let card = null;
    const options = {catalog,document:presets,references,show:value=>{card=value;},
        play:()=>assert.fail('a reference position must not trigger live narration'),isVisible:()=>true,canPlay:()=>true};
    const guide = load('campus-arrival.js').CampusArrivalGuide.create(options);
    guide.setEnabled(true);
    guide.update({campusId:'pingleyuan',simulated:false,position:{
        source:'geolocation',timestamp:Date.now(),latitude:four.latitude,longitude:four.longitude,accuracy:5}});
    assert.equal(card,null);
    guide.update({campusId:'tongzhou',simulated:true,time:new Date().toISOString(),position:{
        source:'simulated',timestamp:Date.now(),placeId:'pingleyuan-fourth-teaching'}});
    assert.equal(card,null);
});

test('the packaged client starts with its local directory and exposes unavailable Q&A', async () => {
    const status = [];
    const client = load('campus-mobile.js',{fetch:async url => {
        assert.equal(url,'/offline/campus/catalog.json');
        return {ok:true,json:async()=>catalog};
    }}).CampusMobile.create(null,value=>status.push(value));
    const [data,context] = await client.bootstrap();
    assert.equal(client.connected(),false);
    assert.equal(data.version,catalog.version);
    assert.equal(context.contextRevision,0);
    assert.deepEqual(status,[false]);
    await assert.rejects(()=>client.api('/api/campus/chat',{message:'四教在哪里'}),/CAMPUS_SERVICE_UNAVAILABLE/);
    assert.notEqual((await client.api('/api/campus/new',{})).conversationId,context.conversationId);
    client.destroy();
});

test('a connected client binds its catalog and context together and drops late cancellation replies', async () => {
    const requests = [];
    const bridge = {postMessage(message) {
        const call = JSON.parse(message);
        requests.push(call);
        if (call.path.endsWith('/chat')) return;
        const data = call.path.endsWith('/catalog') ? catalog : {conversationId:'phone',contextRevision:0};
        queueMicrotask(()=>this.onmessage({data:JSON.stringify({id:call.id,status:200,data})}));
    }};
    const client = load('campus-mobile.js').CampusMobile.create(bridge,()=>{});
    const [data,context] = await client.bootstrap();
    assert.equal(data.version,catalog.version);
    assert.equal(context.conversationId,'phone');
    assert.equal(client.connected(),true);
    const controller = new AbortController();
    const chat = client.api('/api/campus/chat',{message:'我想去四教'},controller.signal);
    controller.abort();
    await assert.rejects(chat,/CAMPUS_REQUEST_ABORTED/);
    const old = requests.at(-1);
    bridge.onmessage({data:JSON.stringify({id:old.id,status:200,data:{unexpected:true}})});
    client.destroy();
});
