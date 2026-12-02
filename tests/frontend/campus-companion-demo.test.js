const test = require('node:test');
const assert = require('node:assert/strict');
const CampusCompanion = require('../../src/main/resources/static/js/campus-companion.js');
const {page, turn, response, flush} = require('./campus-fixture.cjs');

const walkthroughs = [
    {button:'demoTeachingDeparture', before:/在第四教学楼/, after:/离开第四教学楼/, invitation:/走出教学楼/},
    {button:'demoGateApproach', before:/校内步行/, after:/校门附近/, invitation:/快到校门/}
];

async function start(p, button) {
    await flush();
    p.click('demoToggle');
    p.click(button);
    await flush();
}

for (const scenario of walkthroughs) {
    test(scenario.button + ' offers dining after simulated movement and only sends on acceptance', async () => {
        const p = page();
        await start(p, scenario.button);
        const positionStatus = p.nodes.get('positionStatus');
        const bubble = p.nodes.get('proactiveOffer');
        const spoken = p.utterances.length;
        assert.match(positionStatus.textContent, scenario.before);
        assert.equal(bubble.hidden, true);

        p.tick(1000);
        assert.match(positionStatus.textContent, scenario.after);
        assert.match(p.nodes.get('environmentStatus').textContent, /模拟时间/);
        assert.match(p.nodes.get('offerMessage').textContent, scenario.invitation);
        assert.match(p.nodes.get('offerMessage').textContent, /课堂模拟/);
        assert.equal(bubble.hidden, false);
        assert.equal(p.utterances.length, spoken);
        assert.equal(p.chats().length, 0);
        assert.equal(p.nodes.get('scenePanel').hidden, true);

        p.click('acceptOffer');
        await flush();
        const request = p.chats()[0].body;
        assert.equal(request.origin, 'proactive_accept');
        assert.equal(request.campusId, 'pingleyuan');
        assert.equal(request.message, '看看附近吃什么');
        assert.equal(request.context.simulated, true);
        assert.equal(request.context.position, null);
        assert.equal(bubble.hidden, true);
    });
}

test('busy drafts defer the gate invitation and expired simulated evidence cannot be accepted', async () => {
    const p = page();
    await start(p, 'demoGateApproach');
    const input = p.nodes.get('campusInput');
    input.value = '我还有个问题';
    input.fire('input');
    p.tick(1000);
    assert.equal(p.nodes.get('proactiveOffer').hidden, true);
    p.click('acceptOffer');
    assert.equal(input.value, '我还有个问题');
    assert.equal(p.chats().length, 0);

    input.value = '';
    input.fire('input');
    assert.equal(p.nodes.get('proactiveOffer').hidden, false);
    p.tick(31000);
    p.click('acceptOffer');
    await flush();
    assert.equal(p.nodes.get('proactiveOffer').hidden, true);
    assert.equal(p.chats().length, 0);
});

test('backgrounding and simulation exit discard the previous movement', async () => {
    const p = page();
    await start(p, 'demoTeachingDeparture');
    p.hide();
    p.tick(1000);
    p.show();
    assert.equal(p.nodes.get('proactiveOffer').hidden, true);

    await start(p, 'demoGateApproach');
    p.tick(1000);
    assert.equal(p.nodes.get('proactiveOffer').hidden, false);
    p.click('exitDemo');
    await flush();
    p.click('acceptOffer');
    assert.equal(p.nodes.get('proactiveOffer').hidden, true);
    assert.match(p.nodes.get('environmentStatus').textContent, /真实时间/);
    assert.equal(p.chats().length, 0);
});

test('an opt-out wins over a movement preset awaiting cancellation', async () => {
    const p = page();
    await flush();
    p.click('companionToggle');
    p.send('图书馆在哪');
    await flush();
    await start(p, 'demoGateApproach');
    const cancellation = p.requests.find(request => request.url === '/api/campus/cancel');
    assert.ok(cancellation);
    p.click('companionToggle');
    cancellation.resolve(response({conversationId:'conversation-1',contextRevision:1,campusId:null,placeId:null}));
    await flush();
    p.tick(1000);

    assert.equal(p.nodes.get('companionToggle').getAttribute('aria-pressed'), 'false');
    assert.match(p.nodes.get('environmentStatus').textContent, /真实时间/);
    assert.equal(p.nodes.get('proactiveOffer').hidden, true);
});

test('movement triggers require a fresh lunchtime event for the current simulated campus', () => {
    const now = Date.parse('2026-12-02T04:00:30Z');
    const movement = {kind:'near-gate',campusId:'pingleyuan',timestamp:now};
    const base = {simulated:true,campusId:'pingleyuan',visible:true,busy:false,contextRevision:0,
        position:null,hour:12,movement};
    for (const changes of [{simulated:false},{campusId:'tongzhou'},{hour:14},
        {movement:{...movement,timestamp:now-31000}},{movement:{...movement,timestamp:now+1}},
        {movement:{...movement,kind:'unrecognized'}}]) {
        const state = CampusCompanion.create({now:() => now});
        state.setEnabled(true);
        state.update({...base,...changes});
        assert.equal(state.offer(), null);
    }

    const state = CampusCompanion.create({now:() => now});
    state.setEnabled(true);
    state.update(base);
    assert.match(state.offer().message, /快到校门/);
});

test('gate acceptance shows sourced campus dining and yields a user-opened nearby search link', async () => {
    const p = page();
    await start(p, 'demoGateApproach');
    p.tick(1000);
    p.click('acceptOffer');
    await flush();
    p.chats()[0].resolve(response(turn(1, null, {
        sceneAction:{type:'SHOW_DINING',placeIds:['pingleyuan-north-dining']},
        context:{campusId:'pingleyuan',simulated:true,position:null,placeId:null}
    })));
    await flush();

    const content = p.nodes.get('sceneContent');
    const diningList = content.children.find(node => node.classList.contains('place-list'));
    const diningCard = diningList.children[0];
    assert.match(diningCard.textContent, /北区餐厅.*资料核验.*学校资料/);
    const actions = content.children.find(node => node.classList.contains('scene-actions'));
    assert.ok(content.children.indexOf(actions) < content.children.indexOf(diningList));
    const search = actions.children[0];
    assert.match(search.textContent, /高德.*周边餐饮/);
    const url = new URL(search.href);
    assert.equal(url.hostname, 'uri.amap.com');
    assert.equal(url.pathname, '/search');
    assert.match(url.searchParams.get('keyword'), /平乐园.*餐饮/);
    assert.equal(url.searchParams.get('center'), null);
    assert.equal(p.calls.some(call => call.url.includes('amap.com')), false);
});
