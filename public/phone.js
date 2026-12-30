// Use the same navigation, model and GPU controls as the desktop shell.
export function setupPhoneNavigation(applySidebar) {
  const byId = id => document.getElementById(id);
  const app = byId('app'), main = app.querySelector('main');
  const shade = app.querySelector('.phone-shade');
  const panels = { chats: byId('sidebar'), widgets: byId('utility-menu') };
  const phone = matchMedia('(max-width: 820px), (pointer: coarse) and (max-height: 560px)');
  const trigger = side => byId(side === 'chats' ? 'sidebar-toggle' : 'more-options');
  let opened = '', drag;

  function show(side = '') {
    const previous = opened;
    opened = side;
    app.dataset.drawer = side;
    applySidebar();
    main.inert = !!side;
    panels.chats.inert = side === 'widgets';
    panels.widgets.inert = phone.matches && side !== 'widgets';
    trigger('widgets').setAttribute('aria-expanded',String(side === 'widgets'));
    if (side === 'widgets') byId('model-chip').focus();
    else if (side === 'chats') trigger(side).focus();
    else if (previous && phone.matches) trigger(previous).focus({preventScroll:true});
  }

  function layout() {
    cancel();
    if (panels.widgets.matches(':popover-open')) panels.widgets.hidePopover();
    panels.widgets.toggleAttribute('popover', !phone.matches);
    app.toggleAttribute('data-phone', phone.matches);
    show();
  }
  layout();
  phone.addEventListener('change', layout);
  shade.onclick = () => show();
  // Close before dispatch so the destination can take focus, including dialogs.
  app.addEventListener('click', event => {
    if (!phone.matches) return;
    const action = event.target.closest('[data-action]')?.dataset.action;
    if (!opened && action === 'toggle-chat-search') {
      show('chats');
      if (!byId('chat-search-wrap').hidden) {
        event.stopPropagation();
        byId('chat-search').focus();
      }
    } else if (opened && action && !['toggle-sidebar','phone-panel','more-options','toggle-projects','toggle-chat-search','toggle-chat-menu'].includes(action)) {
      show();
    }
  });
  document.addEventListener('keydown', event => {
    if (opened && event.key === 'Escape' && !event.defaultPrevented && byId('chat-menu').hidden &&
        !document.querySelector('dialog[open], :popover-open')) {
      event.preventDefault();
      show();
    }
  });

  // Leave horizontal scrollers, text selection, form controls and overlays alone.
  function reserved(target) {
    if (target.closest('input, textarea, select, [contenteditable], [role="slider"], pre, video, canvas:not(.orb-stage canvas)')) return true;
    for (let n = target; n && n !== app; n = n.parentElement) {
      if (n.scrollWidth > n.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(n).overflowX)) return true;
    }
    return false;
  }
  function blocked() {
    return !phone.matches || !byId('pair-screen').hidden || !document.getSelection()?.isCollapsed ||
      (window.visualViewport?.scale || 1) > 1.01 ||
      document.querySelector('dialog[open], :popover-open, #chat-menu:not([hidden]), .composer-menu:not([hidden])');
  }
  function cancel() {
    drag = null;
    if (!app.dataset.drag) return;
    delete app.dataset.drag;
    app.style.removeProperty('--reveal');
    applySidebar();
  }
  app.addEventListener('touchstart', event => {
    cancel();
    if (event.touches.length !== 1 || blocked() || reserved(event.target)) return;
    const {clientX:x, clientY:y} = event.touches[0];
    drag = {x, y, start:event.timeStamp, from:opened};
  }, {passive:true});

  function move(event) {
    if (!drag) return;
    if (event.touches.length !== 1 || !event.cancelable || opened !== drag.from) return cancel();
    const {clientX, clientY} = event.touches[0];
    const dx = clientX - drag.x, dy = clientY - drag.y;
    if (!drag.side) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 9) return;
      if (Math.abs(dx) < Math.abs(dy) * 1.5 || blocked()) return cancel();
      const side = opened || (dx > 0 ? 'chats' : 'widgets');
      if (opened && (dx > 0) === (side === 'chats')) return cancel();
      drag.side = side;
      app.dataset.drag = side;
      applySidebar();
      drag.width = panels[side].offsetWidth;
    }
    event.preventDefault();
    const delta = dx * (drag.side === 'chats' ? 1 : -1);
    const reveal = (opened ? 1 : 0) + delta / drag.width;
    app.style.setProperty('--reveal', Math.max(0, Math.min(1, reveal)));
  }
  // A desktop with a touch screen should not have to wait on our gesture handler.
  function track() {
    if (phone.matches) app.addEventListener('touchmove', move, {passive:false});
    else app.removeEventListener('touchmove', move);
  }
  phone.addEventListener('change', track);
  track();

  app.addEventListener('touchend', event => {
    const gesture = drag;
    cancel();
    if (!gesture?.side || gesture.from !== opened || blocked()) return;
    const dx = event.changedTouches[0].clientX - gesture.x;
    const distance = dx * (gesture.side === 'chats' ? 1 : -1) * (opened ? -1 : 1);
    const elapsed = event.timeStamp - gesture.start;
    if (distance > gesture.width * .32 || (distance > 44 && distance > elapsed * .45)) {
      show(opened ? '' : gesture.side);
    }
  }, {passive:true});
  app.addEventListener('touchcancel', cancel);
  window.addEventListener('blur', cancel);
  return show;
}
