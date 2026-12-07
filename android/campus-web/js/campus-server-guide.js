/* Confirm entries and exits from successive MOB-02 responses. */
(function (root) {
    'use strict';

    function create(options) {
        var controller = null, current = null, candidate, visits = 0, latestSample = -Infinity;
        var now = options.now || Date.now;

        function clearCandidate() { candidate = undefined; visits = 0; }

        function suspend() {
            if (controller) controller.abort();
            controller = null; clearCandidate();
        }

        async function update(environment) {
            if (!options.active() || !environment || environment.simulated) { suspend(); return; }
            var sample = environment.position;
            if (!sample || sample.source !== 'geolocation' || !Number.isFinite(sample.timestamp)
                    || sample.timestamp <= latestSample || sample.timestamp > now() + 1000) return;
            latestSample = sample.timestamp;
            if (controller) suspend();
            if (now() - sample.timestamp > 30000 || !Number.isFinite(sample.accuracy)
                    || sample.accuracy < 0 || sample.accuracy > 50
                    || !Number.isFinite(sample.latitude) || Math.abs(sample.latitude) > 90
                    || !Number.isFinite(sample.longitude) || Math.abs(sample.longitude) > 180) {
                clearCandidate(); return;
            }
            var own = new AbortController();
            controller = own;
            try {
                var data = await options.match({latitude:sample.latitude,longitude:sample.longitude,
                    coordinate_system:'WGS84',accuracy_m:sample.accuracy},own.signal);
                if (controller !== own || !options.active()) return;
                var point;
                if (data.status === 'matched' && typeof data.point_id === 'string'
                        && /^[a-z0-9][a-z0-9-]{0,63}$/.test(data.point_id)) point = data.point_id;
                else if (data.status === 'outside' && data.point_id === null) point = null;
                else { clearCandidate(); return; }
                if (candidate !== point) { candidate = point; visits = 0; }
                if (++visits === 2 && current !== point) {
                    current = point; options.onChange(current);
                }
            } catch (_) { if (controller === own) clearCandidate(); }
            finally { if (controller === own) controller = null; }
        }

        return {update:update,suspend:suspend,current:function () { return current; },
            reset:function () { suspend(); current = null; latestSample = -Infinity; }};
    }

    root.CampusServerGuide = {create:create};
})(window);
