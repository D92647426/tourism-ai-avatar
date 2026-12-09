/* REQ-069: authored narration reacts to a visit independently of a question turn. */
(function (root) {
    'use strict';
    var roles = {student:'学生',teacher:'教师',staff:'工作人员',visitor:'访客'};

    function coordinates(value) {
        return value && Number.isFinite(value.latitude) && Math.abs(value.latitude) <= 90
            && Number.isFinite(value.longitude) && Math.abs(value.longitude) <= 180;
    }

    function meters(a, b) {
        var radians = Math.PI / 180;
        var arc = Math.sin((b.latitude - a.latitude) * radians / 2) ** 2
            + Math.cos(a.latitude * radians) * Math.cos(b.latitude * radians)
            * Math.sin((b.longitude - a.longitude) * radians / 2) ** 2;
        return 12742000 * Math.atan2(Math.sqrt(arc), Math.sqrt(Math.max(0, 1 - arc)));
    }

    function contains(region, p, radius) {
        return coordinates(region) && coordinates(p) && Number.isFinite(p.accuracy) && p.accuracy >= 0
            && Number.isFinite(radius) && radius > 0 && radius <= 150 && meters(region,p) + p.accuracy <= radius;
    }

    /**
     * REQ-069. Consume detached environment snapshots and emit at most one reading per entry.
     * Caller owns visibility, audio availability and the supplied catalog. See docs/campus_mobile_client.md.
     */
    function create(options) {
        var table = options.document, references = options.references;
        var places = new Map(options.catalog.places.map(function (p) { return [p.id,p]; }));
        var stops = table.stops.filter(function (stop) {
            return places.has(stop.placeId) && stop.scripts
                && Object.keys(roles).every(function (role) { return typeof stop.scripts[role] === 'string' && stop.scripts[role].trim(); });
        });
        var profile = 'student', enabled = false;
        var current = null, pending = false, dismissed = false, snapshot = null;

        function lookup(environment) {
            var p = environment && environment.position, simulation = environment && environment.simulated === true;
            if (!p || p.outside || !Number.isFinite(p.timestamp) || simulation !== (p.source === 'simulated')) return null;
            var time = simulation ? Date.parse(environment.time) : Date.now();
            if (!Number.isFinite(time) || p.timestamp > time + 1000 || time - p.timestamp > 30000) return null;
            var matches = stops.filter(function (stop) {
                var place = places.get(stop.placeId);
                if (environment.campusId && place.campusId !== environment.campusId) return false;
                if (simulation) {
                    if (!coordinates(p)) return p.placeId === stop.placeId;
                    if (p.placeId && p.placeId !== stop.placeId) return false;
                    var point = references.points.find(function (entry) { return entry.placeId === stop.placeId; });
                    return contains(point,p,table.simulationRadiusMeters);
                }
                if (p.source === 'confirmed' && p.placeId === stop.placeId) return true;
                var zone = place.narrationRegion;
                return p.source === 'geolocation' && (!p.coordinateSystem || p.coordinateSystem === 'WGS84')
                    && zone && zone.status === 'verified' && zone.coordinateSystem === 'WGS84'
                    && typeof zone.verifiedAt === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(zone.verifiedAt)
                    && contains(zone,p,zone.radiusMeters);
            });
            if (matches.length !== 1) return null;
            var match = places.get(matches[0].placeId);
            return {stop:matches[0],simulated:simulation,quiet:match.category === 'library' || match.category === 'library-area'};
        }

        function card() {
            if (!current || dismissed) return null;
            var stop = current.stop, place = places.get(stop.placeId);
            return {title:place.name,text:stop.scripts[profile],source:place.sourceUrl,localPlaceId:place.id,
                role:roles[profile],simulated:current.simulated,
                quiet:current.quiet};
        }

        function silence() { current = null; pending = false; dismissed = false; options.show(null); }

        function update(next) {
            snapshot = next;
            if ((!enabled && !(next && next.simulated)) || !options.isVisible()) { if (current) silence(); return; }
            var arrival = lookup(next);
            if (!arrival) { if (current) silence(); return; }
            if (!current || current.stop.placeId !== arrival.stop.placeId || current.simulated !== arrival.simulated) {
                current = arrival; dismissed = false;
                var shown = card();
                pending = !shown.quiet;
                options.show(shown);
            }
            if (pending && options.canPlay()) {
                pending = false;
                options.play(card().text);
            }
        }

        return {
            update:update,
            setEnabled:function (value) { enabled = value === true; update(snapshot); },
            quiet:function () { return !!current && current.quiet; },
            setProfile:function (role) {
                if (!Object.prototype.hasOwnProperty.call(roles,role) || profile === role) return;
                profile = role; pending = false; options.show(card());
            },
            replay:function () {
                var shown = card();
                if (shown && !shown.quiet && options.canPlay()) { pending = false; options.play(shown.text); }
            },
            dismiss:function () { dismissed = true; pending = false; options.show(null); },
            reset:function () { snapshot = null; silence(); }
        };
    }

    root.CampusArrivalGuide = {create:create,roles:roles};
})(window);
