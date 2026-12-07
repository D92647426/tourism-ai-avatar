/* REQ-069: the Android bundle can be used before a campus service is connected. */
(function (root) {
    'use strict';
    var appOrigin = 'https://appassets.androidplatform.net';

    /**
     * Start one consistent local or LAN session. Calling code can keep the same CampusTurn contract.
     * Reject disconnected chat requests with a code, preserving the caller's draft. See docs/campus_mobile_client.md.
     */
    function create(bridge, onConnection) {
        var sequence = 0, waiting = new Map(), connected = false, localContext = null, disposed = false;
        var nonce = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);

        function error(code,status) {
            var problem = new Error(code);
            problem.code = code; problem.status = status;
            return problem;
        }

        function resetLocal() {
            localContext = {conversationId:'mobile-' + nonce + '-' + (++sequence),contextRevision:0,
                campusId:null,placeId:null,timezone:'Asia/Shanghai'};
            return localContext;
        }

        if (bridge) bridge.onmessage = function (event) {
            var reply;
            try { reply = JSON.parse(event.data); } catch (_) { return; }
            var done = reply && waiting.get(reply.id);
            if (done) done(reply);
        };

        function remote(path, body, signal) {
            if (disposed || !bridge) return Promise.reject(error('CAMPUS_SERVICE_UNAVAILABLE',503));
            return new Promise(function (resolve,reject) {
                var id = nonce + '-' + (++sequence);
                var timer = setTimeout(function () { finish(null,error('CAMPUS_SERVICE_TIMEOUT',503)); },24500);
                function abort() { finish(null,error('CAMPUS_REQUEST_ABORTED',0)); }
                function finish(reply, problem) {
                    waiting.delete(id); clearTimeout(timer);
                    if (signal) signal.removeEventListener('abort',abort);
                    if (problem) reject(problem);
                    else if (reply.status >= 200 && reply.status < 300 && reply.data && typeof reply.data === 'object') resolve(reply.data);
                    else reject(error(reply.code || 'CAMPUS_SERVICE_UNAVAILABLE',reply.status || 503));
                }
                if (signal && signal.aborted) { abort(); return; }
                waiting.set(id,finish);
                if (signal) signal.addEventListener('abort',abort,{once:true});
                try { bridge.postMessage(JSON.stringify({id:id,path:path,body:body === undefined ? null : body})); }
                catch (_) { finish(null,error('CAMPUS_SERVICE_UNAVAILABLE',503)); }
            });
        }

        async function bootstrap() {
            try {
                var data = await remote('/api/campus/catalog');
                var context = await remote('/api/campus/context');
                if (disposed || !data || !['campuses','places','tasks','assets'].every(function (key) { return Array.isArray(data[key]); })
                        || typeof context.conversationId !== 'string' || !Number.isSafeInteger(context.contextRevision)) {
                    throw error('INVALID_CAMPUS_RESPONSE',503);
                }
                connected = true; onConnection(true); return [data,context];
            } catch (failure) {
                if (disposed) throw failure;
                connected = false; onConnection(false);
                var response = await root.fetch('/offline/campus/catalog.json');
                if (!response.ok) throw error('LOCAL_CAMPUS_CATALOG_MISSING',503);
                return [await response.json(),resetLocal()];
            }
        }

        function api(path, body, signal) {
            if (connected) return remote(path,body,signal);
            if (path === '/api/campus/new' || path === '/api/campus/context' || path === '/api/campus/cancel') {
                return Promise.resolve(path === '/api/campus/new' || !localContext ? resetLocal() : localContext);
            }
            if (path.startsWith('/api/campus/weather')) return Promise.resolve({status:'unavailable'});
            if (path === '/api/digital-human-config') return Promise.resolve({voiceType:'auto'});
            return Promise.reject(error('CAMPUS_SERVICE_UNAVAILABLE',503));
        }

        return {bootstrap:bootstrap,api:api,connected:function () { return connected; },
            destroy:function () {
                disposed = true;
                waiting.forEach(function (done) { done(null,error('CAMPUS_REQUEST_ABORTED',0)); });
                if (bridge) bridge.onmessage = null;
            }};
    }

    root.CampusMobile = {create:create,embedded:function () { return root.location && root.location.origin === appOrigin; }};
})(window);
