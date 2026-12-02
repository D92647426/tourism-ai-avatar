/* REQ-067. Edit a detached campus catalog and publish it with its revision. */
(function () {
    'use strict';
    var endpoint = '/api/admin/campus/catalog';
    var byId = function (id) { return document.getElementById(id); };
    var groups = {
        campuses:{label:'校区', fields:[
            ['id','编号'], ['name','名称'], ['address','地址'], ['verifiedAt','核验日期'],
            ['sourceUrl','学校来源链接'], ['aliases','别名，每行一个','lines'],
            ['sourceRefs','补充来源（JSON）','json'],
            ['mapPreview','地图范围（JSON）','json','bbox 按西、南、东、北填写，边界点按经度、纬度排列。']
        ]},
        places:{label:'地点', fields:[
            ['id','编号'], ['name','名称'], ['campusId','所属校区','campus'],
            ['category','地点类别'], ['address','地址'], ['verifiedAt','核验日期'],
            ['sourceUrl','学校来源链接'], ['coordinateStatus','入口坐标状态',['unverified','verified']],
            ['summary','地点简介','memo'], ['aliases','别名，每行一个','lines'],
            ['assetIds','素材编号，每行一个','lines'],
            ['coordinates','核验坐标（JSON）','json','核验后填写 WGS84 的 latitude 和 longitude。待核验时用 null。'],
            ['sourceRefs','补充来源（JSON）','json']
        ]},
        tasks:{label:'事项', fields:[
            ['id','编号'], ['name','名称'], ['aliases','问法，每行一个','lines'],
            ['variants','办理方式（JSON）','json',
                'audiences 从 student（学生）、staff（教职工）、visitor（访客）、alumni（校友）中选。暂无办理地点用 null。']
        ]},
        assets:{label:'素材', fields:[
            ['id','编号'], ['kind','类型',['photo','floorplan','character']],
            ['placeId','关联地点','place'], ['path','站内资源路径'],
            ['sourceUrl','原始来源链接'], ['license','许可记录'], ['alt','替代文字与图注','memo']
        ]}
    };
    var working = null, revision = null, group = 'places', selected = 0, controls = [];
    var dirty = false, busy = false, signedIn = false;

    function element(tag, text) {
        var node = document.createElement(tag);
        if (text) node.textContent = text;
        return node;
    }
    function copy(value) { return JSON.parse(JSON.stringify(value)); }
    function message(text, tone) {
        byId('catalogMessage').textContent = text;
        byId('catalogMessage').dataset.tone = tone || '';
    }
    function refreshButtons() {
        byId('workspaceControls').disabled = busy;
        byId('catalogLogout').disabled = busy;
        ['catalogImportButton','catalogExport','catalogAdd','catalogSearch'].forEach(function (id) {
            byId(id).disabled = !working;
        });
        byId('catalogPublish').disabled = !working || !dirty;
    }
    function lock(value) {
        busy = value;
        refreshButtons();
    }
    function changed() {
        dirty = true;
        refreshButtons();
        message('有未发布的修改。');
    }
    function confirmDiscard() {
        return !dirty || window.confirm('替换当前未发布的草稿？需要保留时，可以先导出草稿。');
    }

    /** Parse only catalog shape here. The server validates the complete directory and its references. */
    function isCatalog(value) {
        return value && typeof value.version === 'string' && Object.keys(groups).every(function (key) {
            return Array.isArray(value[key]) && value[key].every(function (row) {
                return row && typeof row === 'object' && !Array.isArray(row);
            });
        });
    }
    function acceptSnapshot(data) {
        if (!data || typeof data.revision !== 'string' || !isCatalog(data.catalog)) throw new Error('未收到可用的校园目录。');
        working = data.catalog; revision = data.revision; dirty = false;
        var labels = {bundled:'正在使用打包目录',saved:'正在使用已发布目录',fallback:'磁盘目录无法读取，正在使用打包目录'};
        byId('publishedSource').textContent = labels[data.source] || '校园目录已加载';
        if (selected >= working[group].length) selected = 0;
        redraw();
    }

    function gate(denied, hint) {
        signedIn = false;
        byId('catalogGate').hidden = false;
        byId('catalogWorkspace').hidden = true;
        byId('catalogLogout').hidden = true;
        byId('publishedSource').hidden = true;
        byId('gateStatus').textContent = hint || (denied ? '请切换到管理员账号。' : '请使用管理员账号登录。');
        byId('catalogLoginForm').hidden = denied;
        byId('catalogSwitchAccount').hidden = !denied;
    }
    function openWorkspace() {
        signedIn = true;
        byId('catalogGate').hidden = true;
        byId('catalogWorkspace').hidden = false;
        byId('catalogLogout').hidden = false;
        byId('publishedSource').hidden = false;
        if (!working) { loadPublished(); return; }
        message('登录已恢复，当前草稿已保留。');
        refreshButtons();
    }
    async function requestCatalog(options) {
        var response = await AuthGuard.apiFetch(endpoint,options);
        var data = await response.json().catch(function () { return {}; });
        if (response.ok) return data;
        var error = new Error(data.message || '请求失败，请重试。');
        error.status = response.status;
        throw error;
    }
    async function showFailure(error) {
        if (error.status === 401) { gate(false,'登录已过期。重新登录后可以继续编辑。'); return; }
        if (error.status === 403) {
            var identity = await AuthGuard.me();
            if (!identity || identity.role !== 'ADMIN') { gate(!!identity); return; }
        }
        message(error.message || '请求失败，请重试。','error');
    }
    async function loadPublished() {
        if (!signedIn || busy || !confirmDiscard()) return;
        lock(true); message('正在读取校园目录…');
        try {
            acceptSnapshot(await requestCatalog({cache:'no-store'}));
            message('已加载当前目录。');
        } catch (failure) { await showFailure(failure); }
        finally { lock(false); }
    }
    async function publish() {
        if (!signedIn || busy || !dirty || !applyFields()) return;
        lock(true); message('正在校验并发布…');
        try {
            var data = await requestCatalog({
                method:'PUT',headers:{'Content-Type':'application/json'},
                body:JSON.stringify({revision:revision,catalog:working})
            });
            acceptSnapshot(data);
            message('已发布。访客刷新页面即可使用最新资料。','good');
        } catch (failure) { await showFailure(failure); }
        finally { lock(false); }
    }

    function recordName(record) { return record.name || record.alt || record.id || '新建条目'; }
    function listRecords() {
        var target = byId('catalogRecords');
        target.replaceChildren();
        if (!working) return;
        var term = byId('catalogSearch').value.trim().toLowerCase();
        working[group].forEach(function (record,index) {
            var names = [recordName(record),record.id,record.campusId].concat(record.aliases || []);
            if (!names.join(' ').toLowerCase().includes(term)) return;
            var row = element('button',recordName(record));
            row.type = 'button'; row.setAttribute('aria-current', String(index === selected));
            row.addEventListener('click',function () {
                if (busy || index === selected || !applyFields()) return;
                selected = index; redraw();
            });
            target.appendChild(row);
        });
        if (!target.children.length) target.appendChild(element('p',term ? '没有符合条件的条目。' : '这个类别还没有条目。'));
    }

    function selectOptions(type) {
        if (type === 'campus' || type === 'place') {
            return working[type === 'campus' ? 'campuses' : 'places'].filter(function (record) {
                return !!record.id;
            }).map(function (record) { return [record.id,recordName(record)]; });
        }
        return type.map(function (item) {
            return [item, {unverified:'待核验',verified:'已核验',photo:'照片',floorplan:'楼层图',character:'角色'}[item] || item];
        });
    }
    function buildField(record, spec) {
        var key = spec[0], name = spec[1], type = spec[2] || 'text', value = record[key];
        var reference = type === 'campus' || type === 'place' || Array.isArray(type);
        var multiline = type === 'memo' || type === 'lines' || type === 'json';
        var label = element('label',name), input = element(reference ? 'select' : multiline ? 'textarea' : 'input');
        input.id = 'record-' + key;
        if (reference) {
            var options = selectOptions(type);
            if (value && !options.some(function (item) { return item[0] === value; })) options.unshift([value,value]);
            options.unshift(['',type === 'place' ? '不关联地点' : '请选择']);
            options.forEach(function (item) {
                var option = element('option',item[1]); option.value = item[0]; input.appendChild(option);
            });
        }
        if (type === 'json') {
            input.rows = key === 'variants' ? 10 : 4;
            input.className = 'json';
            input.spellcheck = false;
            input.value = value === undefined ? '' : JSON.stringify(value,null,2);
        } else if (type === 'lines') {
            input.rows = 3;
            input.value = Array.isArray(value) ? value.join('\n') : '';
        } else {
            if (type === 'memo') input.rows = 3;
            input.value = typeof value === 'string' ? value : '';
        }
        input.addEventListener('input',changed);
        input.addEventListener('change',changed);
        label.appendChild(input);
        if (spec[3]) label.appendChild(element('small',spec[3]));
        byId('catalogFields').appendChild(label);
        return {key:key,name:name,type:type,input:input,initial:input.value};
    }
    function redraw() {
        byId('catalogFields').replaceChildren();
        controls = [];
        var record = working && working[group][selected];
        byId('recordHeading').textContent = record ? recordName(record) : '选择一条资料';
        byId('catalogDelete').hidden = !record;
        if (record) controls = groups[group].fields.map(function (spec) { return buildField(record,spec); });
        Array.from(byId('catalogGroups').children).forEach(function (button) {
            button.setAttribute('aria-pressed',String(button.dataset.group === group));
        });
        listRecords();
        refreshButtons();
    }

    function updateAssetLink(previous, next) {
        if (previous && next && previous.id === next.id && previous.placeId === next.placeId) return;
        if (previous && previous.id && previous.placeId) {
            var oldPlace = working.places.find(function (place) { return place.id === previous.placeId; });
            if (oldPlace && Array.isArray(oldPlace.assetIds)) oldPlace.assetIds = oldPlace.assetIds.filter(function (id) { return id !== previous.id; });
        }
        if (next && next.id && next.placeId) {
            var place = working.places.find(function (record) { return record.id === next.placeId; });
            if (place && Array.isArray(place.assetIds) && !place.assetIds.includes(next.id)) place.assetIds.push(next.id);
        }
    }

    /** Apply checked fields to a copy, preserving everything outside the edited controls. */
    function applyFields() {
        if (!working || !working[group][selected]) return true;
        var previous = working[group][selected], next = copy(previous);
        for (var field of controls) {
            if (field.initial === field.input.value) continue;
            var value = field.input.value.trim();
            if (field.type === 'json') {
                if (!value) { delete next[field.key]; continue; }
                try { next[field.key] = JSON.parse(value); }
                catch (_) {
                    message('请检查“' + field.name + '”的 JSON 格式。','error');
                    field.input.focus(); return false;
                }
            } else if (field.type === 'lines') {
                next[field.key] = value.split(/\r?\n/).map(function (text) { return text.trim(); }).filter(Boolean);
            } else {
                next[field.key] = field.type === 'place' && !value ? null : value;
            }
        }
        if (group === 'assets') updateAssetLink(previous,next);
        working[group][selected] = next;
        controls.forEach(function (field) { field.initial = field.input.value; });
        return true;
    }

    function changeGroup(key) {
        if (busy || !working || group === key || !applyFields()) return;
        group = key; selected = 0;
        byId('catalogSearch').value = '';
        redraw();
    }
    function addRecord() {
        if (busy || !working || !applyFields()) return;
        var campusId = working.campuses[0] ? working.campuses[0].id : '';
        var initial = {
            campuses:{id:'',name:'',aliases:[],address:'',sourceUrl:'',verifiedAt:''},
            places:{id:'',name:'',campusId:campusId,category:'',summary:'',address:'',aliases:[],
                verifiedAt:'',sourceUrl:'',coordinateStatus:'unverified',coordinates:null,assetIds:[]},
            tasks:{id:'',name:'',aliases:[],variants:[{id:'',campusId:campusId,audiences:['student'],
                steps:[],placeId:null,sourceUrl:'',unknownFields:[]}]},
            assets:{id:'',kind:'photo',placeId:null,path:'',alt:'',sourceUrl:'',license:''}
        };
        working[group].push(initial[group]);
        selected = working[group].length - 1;
        byId('catalogSearch').value = '';
        changed(); redraw();
        byId('record-id').focus();
    }
    function removeRecord() {
        var record = working && working[group][selected];
        if (busy || !record || !window.confirm('从草稿移出“' + recordName(record) + '”？')) return;
        if (group === 'assets') updateAssetLink(record,null);
        working[group].splice(selected,1);
        selected = Math.max(0, Math.min(selected,working[group].length-1));
        changed(); redraw();
    }
    async function importFile() {
        var input = byId('catalogImport'), file = input.files[0];
        input.value = '';
        if (busy || !working || !file || !confirmDiscard()) return;
        lock(true);
        try {
            if (file.size > 2 * 1024 * 1024) throw new Error('请选择 2 MiB 以内的校园目录文件。');
            var data;
            try { data = JSON.parse((await file.text()).replace(/^\uFEFF/,'')); }
            catch (_) { throw new Error('文件无法读取，请检查 JSON 格式。'); }
            if (Array.isArray(data)) throw new Error('检测到旧景区资料数组，请从景区入口维护。');
            if (!isCatalog(data)) throw new Error('请导入包含校区、地点、事项和素材的校园目录。');
            working = data; selected = 0; byId('catalogSearch').value = '';
            changed(); redraw();
            message('文件已载入草稿。检查条目后，点击“发布目录”应用。');
        } catch (error) { message(error.message,'error'); }
        finally { lock(false); }
    }
    function exportDraft() {
        if (busy || !working || !applyFields()) return;
        var url = URL.createObjectURL(new Blob([JSON.stringify(working,null,2) + '\n'],{type:'application/json'}));
        var anchor = element('a');
        anchor.href = url; anchor.download = 'campus-catalog.json';
        document.body.appendChild(anchor);
        anchor.click(); anchor.remove();
        window.setTimeout(function () { URL.revokeObjectURL(url); },1000);
    }

    Object.keys(groups).forEach(function (key) {
        var button = element('button',groups[key].label);
        button.type = 'button'; button.dataset.group = key;
        button.addEventListener('click',function () { changeGroup(key); });
        byId('catalogGroups').appendChild(button);
    });
    byId('catalogPublish').addEventListener('click',publish);
    byId('catalogReload').addEventListener('click',loadPublished);
    byId('catalogSearch').addEventListener('input',listRecords);
    byId('catalogAdd').addEventListener('click',addRecord);
    byId('catalogDelete').addEventListener('click',removeRecord);
    byId('catalogImport').addEventListener('change',importFile);
    byId('catalogImportButton').addEventListener('click',function () { byId('catalogImport').click(); });
    byId('catalogExport').addEventListener('click',exportDraft);

    byId('catalogLoginForm').addEventListener('submit',async function (event) {
        event.preventDefault();
        var button = this.querySelector('button[type=submit]');
        if (button.disabled) return;
        var password = byId('catalogPassword');
        button.disabled = true;
        byId('gateStatus').textContent = '正在登录…';
        try {
            var response = await AuthGuard.apiFetch('/api/auth/login',{
                method:'POST',headers:{'Content-Type':'application/json'},
                body:JSON.stringify({username:byId('catalogUsername').value.trim(),password:password.value})
            });
            var data = await response.json();
            if (!response.ok || !data.success) { gate(false,data.message || '登录失败，请重试。'); return; }
            if (data.role === 'ADMIN') openWorkspace(); else gate(true);
        } catch (_) { gate(false,'登录失败，请检查连接。'); }
        finally { password.value = ''; button.disabled = false; }
    });
    byId('catalogSwitchAccount').addEventListener('click',async function () {
        var button = this;
        if (button.disabled) return;
        button.disabled = true;
        try { await AuthGuard.logout(); gate(false); }
        catch (_) { byId('gateStatus').textContent = '暂时无法切换账号，请重试。'; }
        finally { button.disabled = false; }
    });
    byId('catalogLogout').addEventListener('click',async function () {
        if (busy || !confirmDiscard()) return;
        lock(true);
        try {
            await AuthGuard.logout(); working = null; revision = null; dirty = false;
            redraw(); gate(false,'已退出登录。');
        } catch (_) { message('暂时无法退出，请重试。','error'); }
        finally { lock(false); }
    });
    window.addEventListener('beforeunload',function (event) {
        if (dirty) { event.preventDefault(); event.returnValue = ''; }
    });
    AuthGuard.me().then(function (user) {
        if (user && user.role === 'ADMIN') openWorkspace(); else gate(!!user);
    }).catch(function () { gate(false,'暂时无法确认登录状态。'); });
})();
