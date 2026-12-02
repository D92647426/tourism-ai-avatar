const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const test = require('node:test');
const {flush, response} = require('./campus-fixture.cjs');
const root = path.resolve(__dirname,'../../src/main/resources');

function adminPage({role = 'ADMIN', save} = {}) {
    const calls = [];
    const original = JSON.parse(fs.readFileSync(path.join(root,'campus/catalog.json'),'utf8'));
    original.futureField = {owner:'team'};
    original.places[0].maintenanceRef = ['keep'];
    const nodes = new Map();
    class Element {
        constructor() {
            this.children = []; this.events = {}; this.attributes = {}; this.dataset = {};
            this.hidden = false; this.value = ''; this.files = [];
        }
        set id(value) { nodes.set(value,this); }
        addEventListener(name, callback) { this.events[name] = callback; }
        setAttribute(name, value) { this.attributes[name] = value; }
        fire(name) { return this.events[name]?.call(this,{preventDefault(){}}); }
        click() { return this.fire('click'); }
        focus() {}
        appendChild(node) { this.children.push(node); return node; }
        replaceChildren() { this.children = []; }
    }
    for (const [,id] of fs.readFileSync(path.join(root,'static/admin.html'),'utf8').matchAll(/id="([^"]+)"/g)) nodes.set(id,new Element());
    const AuthGuard = {me:async () => role ? {role} : null, apiFetch:async (url,options) => {
        calls.push({url,options});
        return options.method === 'PUT' ? save(JSON.parse(options.body))
            : response({revision:'revision-a',source:'bundled',catalog:structuredClone(original)});
    }};
    const document = {getElementById:id => nodes.get(id),createElement:() => new Element()};
    const window = {addEventListener(){}, confirm:() => true};
    vm.runInNewContext(fs.readFileSync(path.join(root,'static/js/campus-admin.js'),'utf8'),{document,window,AuthGuard});
    return {nodes,calls,original};
}

test('loading and publishing campus edits preserves extra catalog and record fields', async () => {
    let sent;
    const page = adminPage({save:body => {
        sent = body;
        return response({...body,revision:'revision-b',source:'saved'});
    }});
    await flush();
    const summary = page.nodes.get('record-summary');
    summary.value = '校园编辑测试';
    summary.fire('input');
    await page.nodes.get('catalogPublish').click();
    assert.equal(sent.revision,'revision-a');
    assert.equal(sent.catalog.places[0].summary,'校园编辑测试');
    assert.deepEqual(sent.catalog.futureField,{owner:'team'});
    assert.deepEqual(sent.catalog.places[0].maintenanceRef,['keep']);
    assert.match(page.nodes.get('catalogMessage').textContent,/已发布/);
    assert.equal(page.nodes.get('catalogPublish').disabled,true);
});

test('a conflicting publication keeps the edited record available', async () => {
    const page = adminPage({save:() => response({message:'已有更新发布。'},409)});
    await flush();
    const name = page.nodes.get('record-name');
    name.value = '未发布的校园地标';
    name.fire('input');
    await page.nodes.get('catalogPublish').click();
    assert.equal(page.nodes.get('record-name').value,'未发布的校园地标');
    assert.match(page.nodes.get('catalogMessage').textContent,/已有更新发布/);
    assert.equal(page.nodes.get('catalogPublish').disabled,false);
});

test('linking a new media entry updates the place association in the same draft', async () => {
    let saved;
    const page = adminPage({save:body => { saved = body.catalog; return response({...body,source:'saved'}); }});
    await flush();
    page.nodes.get('catalogGroups').children.find(button => button.dataset.group === 'assets').click();
    page.nodes.get('catalogAdd').click();
    for (const [key,value] of Object.entries({
        id:'maintenance-example',kind:'photo',placeId:'pingleyuan-library',path:'/media/campus/example.jpg',
        sourceUrl:'https://lib.bjut.edu.cn/',license:'示例',alt:'目录关联示例'
    })) {
        const input = page.nodes.get('record-' + key);
        input.value = value;
        input.fire('input');
    }
    await page.nodes.get('catalogPublish').click();
    assert.equal(saved.assets.at(-1).placeId,'pingleyuan-library');
    assert.ok(saved.places[0].assetIds.includes('maintenance-example'));
});

test('legacy imports keep the campus draft and visitors cannot initialize the editor', async () => {
    const page = adminPage();
    await flush();
    const file = page.nodes.get('catalogImport');
    file.files = [{size:2,text:async () => '[]'}];
    await file.fire('change');
    assert.equal(page.nodes.get('record-name').value,page.original.places[0].name);
    assert.match(page.nodes.get('catalogMessage').textContent,/旧景区/);
    assert.equal(page.calls.length,1);

    const visitor = adminPage({role:'GUEST'});
    await flush();
    assert.equal(visitor.nodes.get('catalogWorkspace').hidden,true);
    assert.equal(visitor.nodes.get('catalogSwitchAccount').hidden,false);
    assert.equal(visitor.calls.length,0);
});
