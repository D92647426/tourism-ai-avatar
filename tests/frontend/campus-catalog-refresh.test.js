const test = require('node:test');
const assert = require('node:assert/strict');
const {page, response, flush} = require('./campus-fixture.cjs');
const catalog = require('../../src/main/resources/campus/catalog.json');
const oldRevision = 'a'.repeat(43);
const newRevision = 'b'.repeat(43);

function directory(revision) {
    return {...response(catalog), headers:{get:() => revision}};
}
function snapshot(revision) {
    return {conversationId:'conversation-1',contextRevision:0,campusId:null,placeId:null,catalogRevision:revision};
}

test('an open page preserves the next draft when an administrator publishes a new catalog', async () => {
    const stored = new Map();
    const sessionStorage = {
        setItem:(key,value) => stored.set(key,value),
        getItem:key => stored.get(key),
        removeItem:key => stored.delete(key)
    };
    let reloaded = false;
    const p = page({catalogFetch:() => Promise.resolve(directory(oldRevision)),context:snapshot(oldRevision),
        sessionStorage,location:{reload:() => {reloaded = true;}}});
    await flush();

    p.send('我想借书');
    await flush();
    assert.equal(p.chats()[0].body.catalogRevision, oldRevision);
    p.chats()[0].resolve(response({code:'CATALOG_CHANGED'},409));
    await flush();
    assert.equal(p.nodes.get('campusInput').value, '我想借书');
    assert.equal(p.nodes.get('sendMessage').disabled, true);
    assert.equal(p.nodes.get('reloadCatalog').hidden, false);
    assert.equal(p.nodes.get('reloadContext').hidden, true);
    p.click('reloadCatalog');
    assert.equal(reloaded, true);

    const refreshed = page({catalogFetch:() => Promise.resolve(directory(newRevision)),context:snapshot(newRevision),sessionStorage});
    await flush();
    assert.equal(refreshed.nodes.get('campusInput').value, '我想借书');
    assert.equal(refreshed.nodes.get('sendMessage').disabled, false);
    assert.equal(stored.size, 0);
});

test('initialization reacquires catalog and context if a publication splits their reads', async () => {
    let reads = 0;
    const p = page({catalogFetch:() => Promise.resolve(directory(reads++ ? newRevision : oldRevision)),
        context:snapshot(newRevision)});
    await flush();
    p.send('图书馆');
    await flush();
    assert.equal(reads, 2);
    assert.equal(p.chats()[0].body.catalogRevision, newRevision);
});
