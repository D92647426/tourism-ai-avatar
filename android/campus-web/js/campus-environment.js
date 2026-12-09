/* REQ-057/059/061: physical evidence, weather and explicitly simulated companion clock. */
(function (root) {
    'use strict';
    function create(options) {
        var confirmedPosition = null, devicePosition = null, simulatedPosition = null;
        var simulated = false, simulatedCampusId = null, manualSimulation = false, demoTime = 0, demoAnchor = 0, enabled = false;
        var guideTracking = false, locationRequested = false;
        var generation = 0, actionGeneration = 0, demoTimer = null, pulseTimer = null, currentOffer = null, weather = null;
        var context = {}, disposed = false, serverOffset = null, watchId = null, pollTimer = null, exitBoundary = null;
        var weatherGeneration = 0, lastWeatherAt = -Infinity;
        var environmentRevision = 0, environmentIdentity = null, recheck = null;
        var companion = CampusCompanion.create({now:now, places:options.catalog.places, regions:[]});
        var byId = function (id) { return document.getElementById(id); };
        function visible() { return !document.hidden && root.CampusAppActive !== false; }
        function now() { return simulated ? demoTime + (manualSimulation ? 0 : Date.now() - demoAnchor) : Date.now(); }
        function place(id) { return options.catalog.places.find(function (p) { return p.id === id; }); }
        function campusId() { return simulated ? simulatedCampusId : context.campusId; }
        function displayTime() { return now() + (!simulated && serverOffset !== null ? serverOffset : 0); }
        function hour() { return new Date(displayTime() + 8 * 3600000).getUTCHours(); }
        // One request position keeps a single truthful source. GPS never supplies a building claim.
        function physicalPosition() { return simulated ? simulatedPosition : confirmedPosition || devicePosition; }
        function quiet() { var position = physicalPosition(), p = place(position && position.placeId); return !!p && (p.category === 'library' || p.category === 'library-area'); }
        function clearOffer() { currentOffer = null; byId('proactiveOffer').hidden = true; }
        // Timestamps are observations. Only identity/lifecycle boundaries begin a new physical epoch.
        function syncEnvironment(position) {
            var identity = JSON.stringify([context.conversationId,campusId(),simulated,enabled,document.hidden,
                position && position.placeId,position && position.source,position && position.outside]);
            if (identity !== environmentIdentity) {
                environmentIdentity = identity; environmentRevision++; recheck = null;
            }
        }
        function update() {
            if (disposed) return;
            var busy = options.isBusy(), position = physicalPosition(), quietArea = quiet();
            syncEnvironment(position);
            companion.update({visible:visible(), busy:busy, contextRevision:context.contextRevision || 0,
                environmentRevision:environmentRevision,
                campusId:campusId(), placeId:position && position.placeId,
                position:position, hour:hour(), simulated:simulated, quiet:quietArea});
            currentOffer = companion.offer();
            byId('proactiveOffer').hidden = !currentOffer;
            if (currentOffer) byId('offerMessage').textContent = currentOffer.message;
            var p = place(position && position.placeId);
            var clockText = new Date(displayTime() + 8 * 3600000).toISOString().slice(11,16);
            byId('environmentStatus').textContent = simulated ? '模拟时间 ' + clockText + ' · ' + (p ? p.name : '位置待定')
                : '真实时间 ' + clockText + ' · 上海 · ' + (serverOffset === null ? '设备时间' : '服务器校时');
            byId('environmentStatus').dataset.simulated = String(simulated);
            byId('positionStatus').textContent = p ? (simulated ? '模拟位置 ' : '已确认在 ') + p.name
                : position && position.outside ? '模拟位置已离开讲解范围'
                : position ? (simulated ? '模拟坐标，具体建筑未指定' : '已获取设备位置，具体建筑未确认') : '当前位置未确认';
            byId('companionToggle').textContent = enabled ? '陪伴已开' : '开启陪伴';
            byId('companionToggle').setAttribute('aria-pressed', String(enabled));
            var canRecheck = enabled && !simulated && !document.hidden && confirmedPosition && !busy
                && Number.isFinite(confirmedPosition.timestamp) && now() - confirmedPosition.timestamp >= 20000;
            byId('recheckPosition').hidden = !canRecheck;
            byId('recheckHelp').hidden = !enabled || simulated || !confirmedPosition || document.hidden;
            recheck = canRecheck ? {revision:environmentRevision,placeId:confirmedPosition.placeId,timestamp:confirmedPosition.timestamp} : null;
            if (typeof options.onEnvironment === 'function') {
                try { options.onEnvironment(snapshot(), !simulated && devicePosition ? Object.assign({},devicePosition) : null, quietArea); }
                catch (error) { console.error('校园环境订阅更新失败',error); }
            }
        }
        /** REQ-061: return detached state for requests and map subscriptions. See docs/api_reference.md. */
        function snapshot() {
            return JSON.parse(JSON.stringify({simulated:simulated,campusId:campusId() || null,position:physicalPosition(),hour:hour(),
                time:new Date(displayTime()).toISOString(),weather:simulated ? {status:'simulated',label:'晴',temperatureC:18} : weather}));
        }
        function pulse() { update(); if (!disposed) pulseTimer = setTimeout(pulse, 1000); }
        function weatherEvidence(result) {
            var area = byId('weatherEvidence'); area.replaceChildren();
            if (simulated) { area.textContent = '模拟天气，仅用于课堂情境演示。'; return; }
            if (!result || result.status === 'unavailable') { area.textContent = '暂未取得可用天气资料。'; return; }
            area.appendChild(CampusScene.element('p', '天气资料时间 ' + (result.dataTime || result.time || '未提供') + ' · 上海时间'));
            var fetched = Date.parse(result.fetchedAt);
            area.appendChild(CampusScene.element('p', '获取时间 ' + (Number.isFinite(fetched) ? new Date(fetched + 8 * 3600000).toISOString().slice(0,19).replace('T',' ') + ' · 上海时间' : '未提供')));
            area.appendChild(CampusScene.element('p', result.stale ? '当前展示上次资料，请留意资料时间。' : '当前展示最近取得的资料。'));
            if (result.sourceUrl) area.appendChild(CampusScene.link(result.provider || '天气来源',result.sourceUrl));
        }
        async function loadWeather(token) {
            var weatherToken = ++weatherGeneration; lastWeatherAt = Date.now();
            var query = devicePosition ? '?latitude=' + devicePosition.latitude + '&longitude=' + devicePosition.longitude : '';
            try {
                var result = await options.get('/api/campus/weather' + query);
                if (token !== generation || weatherToken !== weatherGeneration || simulated || disposed) return;
                weather = result;
                byId('weatherStatus').textContent = result.status === 'unavailable' ? '天气暂不可用' : result.label + ' ' + result.temperatureC + '℃' + (result.stale ? ' · 上次资料' : '');
                weatherEvidence(result);
            } catch (_) { if (token === generation && weatherToken === weatherGeneration && !simulated) { byId('weatherStatus').textContent = '天气暂不可用'; weatherEvidence(null); } }
        }
        function stopWatch() {
            if (watchId !== null && navigator.geolocation && navigator.geolocation.clearWatch) navigator.geolocation.clearWatch(watchId);
            watchId = null; clearTimeout(pollTimer); pollTimer = null;
        }
        function locate() {
            if (simulated || !visible() || disposed) return;
            locationRequested = true;
            stopWatch(); var token = ++generation; devicePosition = null; update();
            if (!confirmedPosition) byId('positionStatus').textContent = '正在获取位置';
            if (!navigator.geolocation) {
                if (!confirmedPosition) byId('positionStatus').textContent = '设备不支持定位，可在对话中说明起点';
                loadWeather(token); return;
            }
            function received(result) {
                if (token !== generation || simulated || !visible() || disposed) return;
                var c = result.coords;
                if (![c.latitude,c.longitude,c.accuracy].every(Number.isFinite) || c.accuracy < 0 || Math.abs(c.latitude) > 90 || Math.abs(c.longitude) > 180) return;
                devicePosition = {latitude:c.latitude,longitude:c.longitude,accuracy:c.accuracy,timestamp:result.timestamp,source:'geolocation'};
                update(); if (Date.now() - lastWeatherAt >= 60000 || !weather) loadWeather(token);
            }
            function failed() {
                if (token !== generation || simulated || disposed) return;
                devicePosition = null; update();
                if (!confirmedPosition) byId('positionStatus').textContent = '定位未获许可或暂不可用，可在对话中说明起点';
                loadWeather(token);
            }
            var settings = {enableHighAccuracy:true,timeout:10000,maximumAge:0};
            if ((enabled || guideTracking) && navigator.geolocation.watchPosition) watchId = navigator.geolocation.watchPosition(received,failed,settings);
            else {
                // Older WebViews can keep one bounded poll, never overlapping requests.
                function sample() {
                    navigator.geolocation.getCurrentPosition(function (result) { received(result); again(); },function () { failed(); again(); },settings);
                }
                function again() {
                    if ((enabled || guideTracking) && token === generation && !simulated && visible() && !disposed) pollTimer = setTimeout(sample,20000);
                }
                sample();
            }
        }
        function resetEvidence() {
            generation++; stopWatch(); clearTimeout(demoTimer); demoTimer = null; clearOffer(); companion.reset();
            environmentRevision++; recheck = null;
            confirmedPosition = null; devicePosition = null; simulatedPosition = null;
        }
        /** REQ-061: validate and freeze the explicit point before crossing an asynchronous boundary. */
        function virtualInput(input) {
            if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('请提供虚拟定位信息');
            if (!options.catalog.campuses.some(function (campus) { return campus.id === input.campusId; })) throw Error('请选择有效校区');
            var p = input.placeId == null ? null : place(input.placeId);
            if (input.placeId != null && (!p || p.campusId !== input.campusId)) throw Error('虚拟地点须属于所选校区');
            var coordinates = input.latitude !== undefined || input.longitude !== undefined;
            if (coordinates && (!Number.isFinite(input.latitude) || Math.abs(input.latitude) > 90
                    || !Number.isFinite(input.longitude) || Math.abs(input.longitude) > 180 || !Number.isFinite(input.accuracy))) throw Error('请提供成对有效的经纬度和定位精度');
            if (input.accuracy !== undefined && (!Number.isFinite(input.accuracy) || input.accuracy < 0)) throw Error('定位精度须为非负有限数值');
            if (!p && !coordinates) throw Error('请指定地点或虚拟坐标');
            if (!Number.isInteger(input.hour) || input.hour < 0 || input.hour > 23
                    || !Number.isInteger(input.minute) || input.minute < 0 || input.minute > 59) throw Error('请提供有效的模拟时分');
            var position = {source:'simulated'};
            if (p) position.placeId = p.id;
            if (coordinates) { position.latitude = input.latitude; position.longitude = input.longitude; }
            if (input.accuracy !== undefined) position.accuracy = input.accuracy;
            return {campusId:input.campusId,hour:input.hour,minute:input.minute,position:position};
        }
        /**
         * REQ-061: apply a validated, manually advanced virtual position and Shanghai clock.
         * Invalid input rejects with Error. Cancellation, hide/disposal or a newer action returns false.
         * Input fields and map subscription contract are documented in docs/api_reference.md.
         */
        async function applyVirtualPosition(input) {
            var next = virtualInput(input);
            var clock = new Date(Date.now() + 8 * 3600000);
            clock.setUTCHours(next.hour - 8,next.minute,0,0);
            return setVirtualPosition(next.campusId,next.position,clock.getTime());
        }
        async function setVirtualPosition(nextCampusId, position, time) {
            if (disposed || !visible()) return false;
            var intent = ++actionGeneration;
            try { if (await options.onBoundary() === false) return false; }
            catch (_) { return false; }
            if (intent !== actionGeneration || disposed || !visible()) return false;
            resetEvidence(); simulated = true; simulatedCampusId = nextCampusId; manualSimulation = true;
            demoTime = time;
            demoAnchor = Date.now();
            simulatedPosition = Object.assign({},position,{timestamp:demoTime});
            companion.setEnabled(true);
            byId('weatherStatus').textContent = '模拟天气 晴 18℃'; weatherEvidence(null); update();
            byId('demoPanel').hidden = true; byId('demoToggle').setAttribute('aria-expanded','false');
            return true;
        }
        /** Leave all local narration areas while keeping the demo campus and clock. */
        async function simulateDeparture() {
            if (!simulated || !simulatedPosition || simulatedPosition.outside) return false;
            return setVirtualPosition(simulatedCampusId,{source:'simulated',outside:true},now());
        }
        /** REQ-061: a deliberate clock advance supplies the next sample at the same virtual point. */
        function advanceSimulation(seconds) {
            if (seconds === undefined) seconds = 30;
            if (!simulated || !simulatedPosition || !visible() || disposed
                    || !Number.isSafeInteger(seconds) || seconds < 1 || seconds > 3600) return false;
            demoTime = now() + seconds * 1000; demoAnchor = Date.now();
            simulatedPosition = Object.assign({},simulatedPosition,{timestamp:demoTime}); update(); return true;
        }
        async function startDemo(id) {
            var p = place(id), operation = applyVirtualPosition({campusId:p.campusId,placeId:id,hour:12,minute:0});
            var intent = actionGeneration;
            if (!await operation || intent !== actionGeneration || disposed || !visible()) return;
            manualSimulation = false;
            var token = generation;
            demoTimer = setTimeout(function () {
                if (token !== generation || !simulated || document.hidden || disposed) return;
                demoTimer = null; demoTime += 30000; demoAnchor = Date.now();
                simulatedPosition = Object.assign({},simulatedPosition,{timestamp:demoTime}); update();
            }, 1000);
        }
        async function exitDemo() {
            if (disposed || !simulated) return false;
            var intent = ++actionGeneration;
            var exiting = {conversationId:context.conversationId}; exitBoundary = exiting;
            var boundary;
            try { boundary = Promise.resolve(options.onBoundary()); } catch (_) { boundary = Promise.resolve(false); }
            resetEvidence(); simulated = false; simulatedCampusId = null; manualSimulation = false; weather = null;
            companion.setEnabled(enabled);
            weatherEvidence(null); update();
            var synced; try { synced = await boundary; } catch (_) { synced = false; }
            if (exitBoundary === exiting) exitBoundary = null;
            if (intent === actionGeneration && !disposed && visible()) {
                // Cancellation may echo the server's pre-demo confirmation. Leaving the demo
                // explicitly discards it before establishing fresh real-world evidence.
                resetEvidence();
                if (locationRequested) locate();
                else loadWeather(generation);
                return synced !== false;
            }
            return false;
        }
        function setContext(next) {
            if (disposed) return;
            context = next;
            var serverTime = typeof next.serverTime === 'string' ? Date.parse(next.serverTime) : NaN;
            if (Number.isFinite(serverTime)) serverOffset = serverTime - Date.now();
            var physical = place(next.position && next.position.placeId);
            if (!simulated) {
                if (Object.prototype.hasOwnProperty.call(next,'position') && next.position === null) confirmedPosition = null;
                else if (!(exitBoundary && (!next.conversationId || next.conversationId === exitBoundary.conversationId))
                        && physical && physical.campusId === next.campusId && next.position.source === 'confirmed') {
                    confirmedPosition = {placeId:physical.id,source:'confirmed',timestamp:next.position.timestamp};
                }
                if (confirmedPosition && Object.prototype.hasOwnProperty.call(next,'campusId')
                        && place(confirmedPosition.placeId).campusId !== next.campusId) confirmedPosition = null;
            }
            update();
        }
        function accept() {
            if (!currentOffer || options.isBusy()) return;
            var accepted = companion.accept(currentOffer.id); clearOffer();
            if (accepted) options.onAccept(accepted.messageToSend);
        }
        byId('recheckPosition').addEventListener('click', function () {
            var offered = recheck;
            syncEnvironment(physicalPosition());
            if (!offered || offered.revision !== environmentRevision || disposed || document.hidden || simulated || !enabled
                    || options.isBusy() || !confirmedPosition || offered.placeId !== confirmedPosition.placeId
                    || offered.timestamp !== confirmedPosition.timestamp || now() - offered.timestamp < 20000) return;
            confirmedPosition = {placeId:offered.placeId,source:'confirmed',timestamp:now()};
            update();
        });
        byId('acceptOffer').addEventListener('click', accept);
        byId('dismissOffer').addEventListener('click', function () { companion.dismiss(); clearOffer(); });
        byId('companionToggle').addEventListener('click', function () {
            enabled = !enabled; companion.setEnabled(simulated || enabled);
            if (!enabled) { if (!guideTracking) { generation++; stopWatch(); } clearOffer(); }
            update(); if (enabled && !simulated) locate();
        });
        byId('locatePosition').addEventListener('click', locate);
        byId('demoToggle').addEventListener('click', function () { var panel = byId('demoPanel'); panel.hidden = !panel.hidden; byId('demoToggle').setAttribute('aria-expanded',String(!panel.hidden)); });
        byId('demoDining').addEventListener('click', function () { startDemo('pingleyuan-north-dining'); });
        byId('demoLibrary').addEventListener('click', function () { startDemo('pingleyuan-library'); });
        byId('exitDemo').addEventListener('click', exitDemo);
        function onVisibility() {
            if (disposed) return;
            actionGeneration++; generation++; stopWatch(); clearTimeout(demoTimer); clearOffer();
            if (!visible()) {
                devicePosition = null; simulatedPosition = null;
                if (root.CampusAppActive === false) confirmedPosition = null;
                update();
            }
            else if (!simulated) { update(); if (enabled || guideTracking && locationRequested) locate(); }
            else { simulatedPosition = null; update(); byId('positionStatus').textContent = '模拟采样已暂停，请重新选择情境'; }
        }
        document.addEventListener('visibilitychange',onVisibility);
        root.addEventListener('campus-app-visibility',onVisibility);
        loadWeather(generation); pulse();
        return {update:update,setContext:setContext,quiet:quiet,snapshot:snapshot,campusId:campusId,
            applyVirtualPosition:applyVirtualPosition,advanceSimulation:advanceSimulation,
            simulateDeparture:simulateDeparture,exitSimulation:exitDemo,
            setGuideTracking:function (value) {
                guideTracking = value === true;
                if (!guideTracking && !enabled) { generation++; stopWatch(); }
                else if (guideTracking && locationRequested && !simulated) locate();
            },
            reset:function () {
                if (disposed) return;
                actionGeneration++; resetEvidence(); simulated = false; simulatedCampusId = null; manualSimulation = false;
                companion.setEnabled(enabled);
                weather = null; context = {}; weatherEvidence(null); update();
                if ((enabled || guideTracking && locationRequested) && visible()) locate(); else loadWeather(generation);
            },
            destroy:function () {
                disposed = true; actionGeneration++; resetEvidence(); clearTimeout(pulseTimer);
                simulated = false; simulatedCampusId = null; manualSimulation = false; weather = null; exitBoundary = null;
            }};
    }
    root.CampusEnvironment = {create:create};
})(window);
