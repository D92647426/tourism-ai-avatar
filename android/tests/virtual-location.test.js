const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const assets = path.resolve(__dirname, '../campus-web');
const catalog = JSON.parse(readFileSync(path.join(assets, 'offline/campus/catalog.json'), 'utf8'));

function environmentFixture() {
    const elements = new Map();
    const watchers = [];
    const cleared = [];
    const oneShots = [];
    const document = {
        hidden: false, addEventListener() {},
        getElementById(id) {
            if (!elements.has(id)) {
                const events = new Map();
                const attributes = new Map();
                elements.set(id, {dataset: {}, attributes, hidden: false, replaceChildren() {},
                    setAttribute: (key, value) => attributes.set(key, value),
                    addEventListener: (type, handler) => events.set(type, handler),
                    click: () => events.get('click')()});
            }
            return elements.get(id);
        }
    };
    const navigator = {geolocation: {
        watchPosition() { watchers.push(watchers.length + 1); return watchers.at(-1); },
        clearWatch: id => cleared.push(id),
        getCurrentPosition: () => oneShots.push('requested')
    }};
    const context = vm.createContext({document, navigator, console, setTimeout() {}, clearTimeout() {},
        addEventListener() {}});
    context.window = context;
    for (const script of ['campus-companion.js', 'campus-environment.js']) {
        vm.runInContext(readFileSync(path.join(assets, 'js', script), 'utf8'), context);
    }
    const environment = context.CampusEnvironment.create({catalog, isBusy: () => false, onEnvironment() {},
        onBoundary: () => true, get: async () => ({status: 'unavailable'})});
    environment.setContext({campusId: 'pingleyuan'});
    return {environment, document, watchers, cleared, oneShots};
}

const moonLake = {campusId: 'pingleyuan', placeId: 'pingleyuan-moon-lake', hour: 12, minute: 30};
const library = {...moonLake, placeId: 'pingleyuan-library'};

test('virtual entry interrupts device tracking, departure clears the point and exit restarts tracking', async () => {
    const {environment, document, watchers, cleared, oneShots} = environmentFixture();
    environment.setGuideTracking(true);
    document.getElementById('locatePosition').click();
    assert.deepEqual(watchers, [1]);
    assert.equal(await environment.applyVirtualPosition(moonLake), true);
    assert.deepEqual(cleared, [1]);
    assert.equal(environment.snapshot().position.source, 'simulated');
    environment.advanceSimulation(30);
    const virtualClock = environment.snapshot().time;
    assert.equal(await environment.simulateDeparture(), true);
    const outside = environment.snapshot();
    assert.equal(outside.simulated, true);
    assert.equal(outside.position.outside, true);
    assert.equal(outside.position.placeId, undefined);
    assert.equal(outside.position.latitude, undefined);
    assert.equal(outside.time, virtualClock);
    assert.deepEqual(watchers, [1]);
    assert.deepEqual(oneShots, []);

    assert.equal(await environment.applyVirtualPosition(library), true);
    assert.equal(environment.quiet(), true);
    assert.equal(await environment.exitSimulation(), true);
    assert.equal(environment.snapshot().simulated, false);
    assert.equal(environment.snapshot().position, null);
    assert.equal(environment.quiet(), false);
    assert.equal(document.getElementById('companionToggle').attributes.get('aria-pressed'), 'false');
    assert.deepEqual(watchers, [1, 2]);
    environment.destroy();
});

test('exit restores the real mode without requesting a first-time device permission', async () => {
    const {environment, watchers, oneShots} = environmentFixture();
    assert.equal(await environment.applyVirtualPosition(moonLake), true);
    assert.equal(await environment.exitSimulation(), true);
    assert.equal(environment.snapshot().simulated, false);
    assert.equal(environment.snapshot().position, null);
    assert.deepEqual(watchers, []);
    assert.deepEqual(oneShots, []);
    environment.destroy();
});
