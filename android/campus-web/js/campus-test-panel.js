/* Keep test controls out of the visitor flow. Three taps are a shortcut, not access control. */
(function (root) {
    'use strict';
    function counter(onOpen, options) {
        var start = -Infinity, count = 0;
        var now = options && options.now || function () { return root.performance.now(); };
        function reset() { start = -Infinity; count = 0; }
        return {reset:reset,tap:function () {
            var current = now();
            if (current - start > 900 || current < start) { start = current; count = 0; }
            if (++count === 3) { reset(); onOpen(); }
        }};
    }
    function attach(trigger, panel, close) {
        var clicks = counter(function () {
            if (!panel.open) panel.showModal();
        });
        trigger.addEventListener('click',clicks.tap);
        trigger.addEventListener('blur',clicks.reset);
        close.addEventListener('click',function () { panel.close(); });
        panel.addEventListener('close',function () {
            clicks.reset(); trigger.focus({preventScroll:true});
        });
        root.document.addEventListener('visibilitychange',clicks.reset);
    }
    root.CampusTestPanel = {counter:counter,attach:attach};
})(window);
