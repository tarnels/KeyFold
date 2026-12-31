import { browser } from 'wxt/browser';
import { defineUnlistedScript } from 'wxt/utils/define-unlisted-script';
import { fieldRole, findLoginPlan, inSameOriginFrames, passwordChangePlan, planFor, samePlan, scriptedSubmitForm,
  submissionOwner, submittedLoginPlan, verificationFields, type FieldPlan, type SubmitGesture } from '../fill/form';
import { activeInput, eventField, fillRoots, type FillRoot } from '../fill/dom';
import { chooserSizeMessage, chooserTokenMessage, pageChannel, type ChooserMode, type FillPreferences, type PageTarget } from '../fill/protocol';
import { closeSaveCard, showSaveCard } from '../fill/save-card';
import { installMethodWatcher, signedInPage } from '../methods/page';

interface LoginNavigateEvent extends Event {
  userInitiated: boolean;
  navigationType: string;
  destination: { url: string; sameDocument: boolean };
  downloadRequest: string | null;
  formData: FormData | null;
}

type Preparation = 'automatic' | 'inspection' | 'chooser';

export default defineUnlistedScript(() => {
  const marker = '__keyPocketFormInstalled';
  const isolated = globalThis as typeof globalThis & Record<string, unknown>;
  if (isolated[marker]) return;
  if (location.protocol !== 'https:' || window.origin !== location.origin) return;
  const framed = window !== window.top;
  const embedded = !inSameOriginFrames();
  isolated[marker] = true;
  const passwordSubmitted = embedded ? undefined : installMethodWatcher();

  let prepared: { plan: FieldPlan; target: PageTarget; href: string; expiresAt: number; mode: Preparation } | undefined;
  let chooser: HTMLIFrameElement | undefined;
  let chooserHeight = 100;
  let timeout: number | undefined;
  let suggestions = false;
  let automatic = false;
  let chooserMode: ChooserMode = 'focus';
  let preferencesRequest = 0;
  let pendingPassword: HTMLInputElement | undefined;
  let icon: HTMLButtonElement | undefined;
  let iconField: HTMLInputElement | undefined;
  let suppressFocusTrigger = false;
  let generation = 0;
  let reminderRegion: HTMLElement | null = null;
  let grant: { vaultId: string; expiresAt: number | null } | undefined;
  let checking: Promise<void> | undefined;
  let shadowSubmits: AbortController | undefined;
  let reminderRequest = 0;
  let loginEnterHeld = false;
  let submittedRegion: WeakRef<HTMLElement> | undefined;
  let submittedAction: WeakRef<Element> | undefined;
  let existingChallenges: WeakSet<HTMLInputElement> | undefined;
  let awaitingVerification = false;
  let loginNavigationUntil = 0;
  let scriptedClick: { confirm: () => void; cancel: () => void; allowReload?: boolean; change?: boolean; verification?: HTMLElement } | undefined;
  const filled = new WeakMap<HTMLInputElement, string>();
  const unchangedFill = new WeakMap<HTMLInputElement, string>();
  let lastPassword: WeakRef<HTMLInputElement> | undefined;
  const modeUpdates = new MutationObserver(checkPasswordMode);
  let attempted: { plan: FieldPlan; href: string; username?: string } | undefined;
  let autoTimer = 0;
  let observedRoots: FillRoot[] | undefined;
  const formAttributes = ['type', 'disabled', 'readonly', 'form', 'action', 'formaction', 'hidden', 'aria-hidden', 'inert', 'autocomplete',
    'style', 'class', 'aria-label', 'aria-labelledby', 'aria-disabled', 'role', 'id', 'name', 'placeholder', 'for', 'href', 'value'];
  const observeForms = { attributes: true, childList: true, characterData: true, subtree: true, attributeFilter: formAttributes };
  const extensionOrigin = new URL(browser.runtime.getURL('/chooser.html')).origin;
  const viewUpdates = new MutationObserver(() => {
    if (pendingPassword && !pendingPassword.readOnly) {
      const field = pendingPassword;
      close();
      if (!document.hidden && field === activeInput()) showField(field, true);
    } else if (prepared && !proposal(prepared.target.token)) close();
  });
  const autoUpdates = new MutationObserver(records => {
    const changed = records.filter(record => record.target !== icon && record.target !== chooser);
    if (changed.some(record => record.type === 'childList')) observedRoots = undefined;
    if (changed.length) watchForAutomaticFill();
  });
  const frameUpdates = framed ? new IntersectionObserver(([entry]) => {
    if (entry?.isIntersecting && 'isVisible' in entry && entry.isVisible === true) watchForAutomaticFill(true);
  }, { root: null, ...{ trackVisibility: true, delay: 100 } }) : undefined;
  const iconSize = new ResizeObserver(positionFieldIcon);

  function close() {
    viewUpdates.disconnect();
    generation++;
    chooser?.remove();
    chooser = undefined;
    prepared = undefined;
    pendingPassword = undefined;
    window.clearTimeout(timeout);
  }

  function prepare(plan: FieldPlan, mode: Preparation): PageTarget {
    close();
    const target = { token: crypto.randomUUID(), use: plan.use, username: Boolean(plan.username), password: Boolean(plan.password), destinations: plan.destinations };
    prepared = { plan, target, href: location.href, expiresAt: Date.now() + 90_000, mode };
    viewUpdates.observe(document.documentElement, observeForms);
    const root = plan.trigger.getRootNode();
    if (root instanceof ShadowRoot) viewUpdates.observe(root, observeForms);
    timeout = window.setTimeout(close, 90_000);
    return target;
  }

  function proposal(token: unknown) {
    if (!prepared || token !== prepared.target.token || prepared.href !== location.href || prepared.expiresAt <= Date.now()
      || document.hidden || (!embedded && !inSameOriginFrames())) return undefined;
    const current = fillablePlan(prepared.mode === 'automatic' ? findLoginPlan(true) : planFor(prepared.plan.trigger, prepared.plan.use));
    return current && samePlan(current, prepared.plan) ? current : undefined;
  }

  function fillablePlan(plan: FieldPlan | undefined) {
    if (!embedded) return plan;
    if (plan?.use !== 'login' || !plan.password || !plan.username
      || plan.destinations.some(origin => origin !== location.origin)) return undefined;
    const { username, password } = plan;
    return password.form === username.form ? plan : undefined;
  }

  function confirmedPlan({ token, username }: { token: unknown; username?: unknown }) {
    const plan = proposal(token);
    const account = plan?.username;
    if (plan?.use === 'login' && account && typeof username === 'string') {
      if (prepared?.mode === 'automatic' && account.value && account.value !== username) return;
      if ((account.readOnly || account.matches(':disabled')) && account.value !== username) return;
    }
    return plan;
  }

  // A rounded overflow clip may hide the frame from IntersectionObserver v2.
  // Verify the clipping ancestor itself and hit-test the frame in the parent.
  async function visibleFrameClip(src: string) {
    if (framed || document.hidden) return false;
    const frames = [...document.querySelectorAll('iframe')].filter(frame => frame.src === src);
    const frame = frames[0];
    if (!frame || frames.length !== 1 || !frame.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
    let clip: Element | undefined;
    for (let el: Element | null = frame; el; el = el.parentElement) {
      const style = getComputedStyle(el);
      if (!clip && style.overflow === 'hidden' && style.borderRadius !== '0px') clip = el;
      if (style.opacity !== '1' || style.filter !== 'none' || style.transform !== 'none') return false;
    }
    if (!clip) return false;
    const visible = await new Promise<boolean>(resolve => {
      const finish = (ok: boolean) => { observer.disconnect(); window.clearTimeout(timeout); resolve(ok); };
      const observer = new IntersectionObserver(([entry]) => finish(!!entry?.isIntersecting && 'isVisible' in entry && entry.isVisible === true),
        { root: null, ...{ trackVisibility: true, delay: 100 } });
      const timeout = window.setTimeout(() => finish(false), 500);
      observer.observe(clip!);
    });
    if (!visible || !frame.isConnected || frame.src !== src) return false;
    const rect = frame.getBoundingClientRect();
    return rect.width >= 200 && rect.height >= 180 && [0.1, 0.5, 0.9].every(x =>
      [0.1, 0.3, 0.5, 0.7, 0.9].every(y => document.elementFromPoint(rect.x + rect.width * x, rect.y + rect.height * y) === frame));
  }

  function visibleEmbeddedForm(plan: FieldPlan | undefined, clipVisible: boolean): Promise<boolean> {
    if (!plan) return Promise.resolve(false);
    const root = document.documentElement;
    const controls = new Set([root, plan.trigger, plan.username, plan.password, plan.confirmation].filter(element => element !== undefined));
    return new Promise(resolve => {
      const finish = (visible: boolean) => { observer.disconnect(); window.clearTimeout(deadline); resolve(visible); };
      const options = { root: null, trackVisibility: true, delay: 100 };
      // The root measures occlusion by ancestor documents. Each control must intersect the viewport.
      const observer = new IntersectionObserver(entries => finish(entries.length === controls.size
        && entries.every(entry => entry.isIntersecting && entry.intersectionRatio > 0
          && (entry.target !== root || 'isVisible' in entry && entry.isVisible === true
            || (clipVisible && entry.intersectionRatio === 1)))), options);
      const deadline = window.setTimeout(() => finish(false), 500);
      for (const element of controls) observer.observe(element);
    });
  }

  function withoutFocusTrigger(action: () => void) {
    const previous = suppressFocusTrigger;
    suppressFocusTrigger = true;
    try { action(); } finally { suppressFocusTrigger = previous; }
  }

  function forgetWrittenValue(event: Event) {
    if (event.currentTarget instanceof HTMLInputElement) unchangedFill.delete(event.currentTarget);
  }

  function stopWatchingPassword() {
    modeUpdates.disconnect();
    const field = lastPassword?.deref();
    if (field) {
      field.removeEventListener('input', forgetWrittenValue, true);
      unchangedFill.delete(field);
    }
    lastPassword = undefined;
  }

  // Some sites turn the same password node into a visible SMS input without clearing it.
  // Only undo our own unchanged write. A user edit or a replacement code belongs to the site.
  function checkPasswordMode() {
    const field = lastPassword?.deref();
    if (!field?.isConnected) { stopWatchingPassword(); return; }
    if (unchangedFill.has(field) && unchangedFill.get(field) !== field.value) unchangedFill.delete(field);
    if (fieldRole(field) !== 'otp') return;
    const clear = unchangedFill.has(field);
    stopWatchingPassword();
    filled.delete(field);
    if (attempted?.plan.password === field) attempted = undefined;
    if (clear) {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, '');
      field.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      field.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }

  function watchPasswordMode(field: HTMLInputElement) {
    stopWatchingPassword();
    lastPassword = new WeakRef(field);
    unchangedFill.set(field, field.value);
    field.addEventListener('input', forgetWrittenValue, { capture: true, once: true });
    modeUpdates.observe(field.getRootNode(), observeForms);
    checkPasswordMode();
  }

  async function apply(message: { token: unknown; username?: unknown; password?: unknown }) {
    const automatic = prepared?.mode === 'automatic';
    const href = location.href;
    const plan = confirmedPlan(message);
    if (!plan) { close(); return { applied: false }; }
    const values: [HTMLInputElement, string][] = [];
    if (plan.use === 'login' && plan.username && !plan.username.readOnly && !plan.username.matches(':disabled') && (!automatic || !plan.username.value)
      && typeof message.username === 'string' && message.username) values.push([plan.username, message.username]);
    if (plan.password && typeof message.password === 'string' && message.password) {
      values.push([plan.password, message.password]);
      if (plan.confirmation) values.push([plan.confirmation, message.password]);
    }
    if (!values.length) { close(); return { applied: false }; }
    const username = plan.use === 'generate' ? (plan.username?.value ?? '').slice(0, 1024) : undefined;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    if (!setter) return { applied: false };
    // A controlled form can restore its previous state after each input event.
    // Finish one field and recheck the target before revealing the next value.
    let applied = true;
    withoutFocusTrigger(() => {
      for (const [index, [field, value]] of values.entries()) {
        if (index && !confirmedPlan(message)) { applied = false; break; }
        setter.call(field, value);
        field.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
        field.dispatchEvent(new Event('change', { bubbles: true }));
        if (!field.isConnected || field.value !== value) { applied = false; break; }
        if (plan.use === 'login' && field === plan.password) {
          watchPasswordMode(field);
          if (field.value !== value) { applied = false; break; }
        }
      }
      close();
      if (!automatic && plan.trigger.isConnected) plan.trigger.focus({ preventScroll: true });
    });
    if (!applied) return { applied: false };
    // Let page-side input handlers finish their queued state updates before acknowledging a write.
    await new Promise(resolve => window.setTimeout(resolve, 0));
    if (href !== location.href || values.some(([field, value]) => !field.isConnected || field.value !== value)) return { applied: false };
    if (plan.use === 'login') filled.set(plan.password ?? plan.trigger, href);
    return { applied: true, username };
  }

  function stopAutomaticFill() {
    autoUpdates.disconnect();
    frameUpdates?.disconnect();
    window.clearTimeout(autoTimer);
    autoTimer = 0;
    observedRoots = undefined;
    attempted = undefined;
  }

  function tryAutomaticFill() {
    autoTimer = 0;
    if (document.hidden || !suggestions || !automatic) return;
    if (!observedRoots) {
      observedRoots = fillRoots();
      autoUpdates.disconnect();
      for (const root of observedRoots) autoUpdates.observe(root === document ? document.documentElement : root, observeForms);
    }
    if (prepared || pendingPassword) return;
    const plan = fillablePlan(findLoginPlan(true, observedRoots));
    const href = location.href;
    const username = plan?.username?.value;
    if (!plan || filled.get(plan.password ?? plan.trigger) === href
      || (attempted?.href === href && attempted.username === username && samePlan(attempted.plan, plan))) return;
    attempted = { plan, href, username };
    const target = prepare(plan, 'automatic');
    void browser.runtime.sendMessage({ channel: pageChannel, type: 'auto-fill', target }).catch(() => undefined).finally(() => {
      if (prepared?.target.token === target.token) close();
      watchForAutomaticFill();
    });
  }

  function watchForAutomaticFill(retry = false) {
    if (!suggestions || !automatic || document.hidden) return;
    if (retry) attempted = undefined;
    frameUpdates?.observe(document.documentElement);
    if (!autoTimer) autoTimer = window.setTimeout(tryAutomaticFill, 120);
  }

  function reloadPreferences() {
    const sequence = ++preferencesRequest;
    void browser.runtime.sendMessage({ channel: pageChannel, type: 'preferences' }).then(response => {
      if (sequence !== preferencesRequest || !response?.ok || !response.data) return;
      const value: FillPreferences = response.data;
      automatic = value.automatic;
      if (chooserMode !== value.chooser) { close(); removeFieldIcon(); }
      chooserMode = value.chooser;
      const focusedDuringStartup = !suggestions && navigator.userActivation.isActive;
      start(value.enabled);
      if (suggestions && !chooser) showField(activeInput(), focusedDuringStartup);
      if (automatic) watchForAutomaticFill(true);
      else stopAutomaticFill();
    }).catch(() => undefined);
  }

  function start(enabled: boolean) {
    if (suggestions === enabled) return;
    suggestions = enabled;
    if (suggestions) {
      document.addEventListener('click', onClick, true);
      document.addEventListener('mousedown', onLoginMouseDown, true);
      document.addEventListener('beforeinput', onLoginEdit, true);
      document.addEventListener('keydown', onKey, true);
      document.addEventListener('keyup', onKeyUp, true);
      document.addEventListener('focusin', onLoginFocus, true);
      if (!embedded) {
        document.addEventListener('submit', onSubmit, true);
        checkReminder(document.querySelector('input[type="password"]'));
      }
      watchForAutomaticFill();
    } else {
      loginEnterHeld = false;
      loginNavigationUntil = 0;
      document.removeEventListener('click', onClick, true);
      document.removeEventListener('mousedown', onLoginMouseDown, true);
      document.removeEventListener('beforeinput', onLoginEdit, true);
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('keyup', onKeyUp, true);
      document.removeEventListener('focusin', onLoginFocus, true);
      document.removeEventListener('submit', onSubmit, true);
      shadowSubmits?.abort();
      shadowSubmits = undefined;
      stopAutomaticFill();
      stopWatchingPassword();
      forgetForm();
      close();
      removeFieldIcon();
    }
  }

  function forgetForm() {
    scriptedClick?.cancel();
    reminderRequest++;
    reminderRegion = null;
    grant = undefined;
    checking = undefined;
  }

  function onLoginFocus(event: FocusEvent) {
    if (!event.isTrusted) return;
    const field = eventField(event);
    if (!embedded) checkReminder(field ?? null);
    if (!suppressFocusTrigger) showField(field, navigator.userActivation.isActive);
  }

  function onLoginMouseDown(event: MouseEvent) {
    if (event.isTrusted && event.button === 0 && event.target !== icon) showField(eventField(event), true);
  }

  function onLoginEdit(event: InputEvent) {
    const editing = event.isTrusted && (event.cancelable || event.isComposing)
      && event.inputType !== 'insertReplacementText';
    if (editing && prepared?.mode === 'chooser' && eventField(event) === prepared.plan.trigger) close();
  }

  function fieldPlan(field: HTMLInputElement | undefined) {
    if (!field || !['text', 'tel', 'email', 'password'].includes(field.type)) return undefined;
    const plan = planFor(field, 'login');
    return fillablePlan(plan ?? (fieldRole(field) === 'new' ? planFor(field, 'generate') : undefined));
  }

  function showField(field: HTMLInputElement | undefined, show: boolean) {
    if (chooserMode === 'off') return;
    if (pendingPassword && pendingPassword !== field) close();
    const plan = fieldPlan(field);
    if (!plan) {
      removeFieldIcon();
      if (show && field?.readOnly && fieldRole(field) === 'password' && pendingPassword !== field) {
        close();
        pendingPassword = field;
        viewUpdates.observe(field, { attributeFilter: ['readonly'] });
      }
      return;
    }
    showFieldIcon(plan.trigger);
    if (show && chooserMode === 'focus') void open(plan);
  }

  function checkReminder(field: EventTarget | null) {
    if (!suggestions || !(field instanceof HTMLInputElement)) return;
    if (!['username', 'password', 'new'].includes(fieldRole(field))) return;
    watchSubmitRoot(field);
    const scope = submissionOwner(field);
    if (scope === reminderRegion && (!grant || grant.expiresAt === null || grant.expiresAt > Date.now())) return checking;
    forgetForm();
    reminderRegion = scope;
    const request = reminderRequest;
    checking = browser.runtime.sendMessage({ channel: pageChannel, type: 'reminder-allowed' }).then(response => {
      if (request !== reminderRequest) return;
      if (response?.ok && response.data?.vaultId) grant = response.data;
      else forgetForm();
    }).catch(() => { if (request === reminderRequest) forgetForm(); });
    return checking;
  }

  // Submit events do not cross a shadow boundary. Register on the root touched by the user.
  function watchSubmitRoot(field: Element) {
    const root = field.getRootNode();
    if (!(root instanceof ShadowRoot)) return;
    shadowSubmits ??= new AbortController();
    root.addEventListener('submit', onSubmit, { capture: true, signal: shadowSubmits.signal });
  }

  // Verification is a continuation of the same login. Never read the challenge value.
  function continuesVerification(event: Event) {
    const step = scriptedClick?.verification;
    const target = event.composedPath()[0];
    if (!step || !(target instanceof Element) || !step.contains(target)) return false;
    if (target === step && event.type === 'submit') return true;
    if (target instanceof HTMLInputElement && fieldRole(target) === 'otp') return true;
    const button = target.closest('button, [role="button"], input[type="submit"], input[type="button"]');
    const label = button instanceof HTMLInputElement ? button.value : button?.textContent;
    return /^(?:登录|验证|确认|确定|下一步|继续|完成|提交|verify|continue|next|submit)$/i.test(label?.trim() ?? '');
  }

  function onSubmit(event: Event) {
    if (event.isTrusted && event.target instanceof HTMLFormElement && !continuesVerification(event)) {
      scriptedClick?.cancel();
      offerLogin(event.target, 'submit', event instanceof SubmitEvent ? event : undefined);
    }
  }

  function onCustomSubmit(event: MouseEvent | KeyboardEvent) {
    const target = event.composedPath()[0];
    if (target instanceof Element && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
      watchSubmitRoot(target);
      const form = event instanceof MouseEvent && scriptedSubmitForm(target);
      if (form && event instanceof MouseEvent) offerLogin(form, 'submit', event);
      else offerLogin(target, event.type === 'keydown' ? 'enter' : 'click');
    }
  }

  function watchPasswordChange(plan: NonNullable<ReturnType<typeof passwordChangePlan>>, vaultId: string) {
    const { scope, current, password, username } = plan;
    const next = password.value;
    const previous = current?.value;
    const success = () => {
      const message = /密码(?:已(?:成功)?(?:修改|更改|更新|重置|设置)|(?:修改|更改|更新|重置|设置)成功)|password (?:has been |was )?(?:successfully )?(?:changed|updated|reset)/i;
      return message.test(scope.innerText) || [...document.querySelectorAll<HTMLElement>('[role="status"], [role="alert"], [aria-live]')]
        .some(el => el.checkVisibility() && message.test(el.innerText));
    };
    const alreadySuccessful = success();
    const confirm = () => {
      cancel();
      if (document.hidden || loginRejected(document.body)) return;
      loginNavigationUntil = Date.now() + 90_000;
      void browser.runtime.sendMessage({ channel: pageChannel, type: 'submitted-login',
        target: { vaultId, username, password: next, change: true, previous } }).catch(() => undefined);
    };
    const observer = new MutationObserver(() => {
      if (loginRejected(document.body)) cancel();
      else if (!password.isConnected || !password.checkVisibility() || (!alreadySuccessful && success())) confirm();
    });
    const cancel = () => { observer.disconnect(); clearTimeout(expiry); scriptedClick = undefined; };
    const expiry = window.setTimeout(cancel, 30_000);
    scriptedClick?.cancel();
    submittedRegion = new WeakRef(scope);
    scriptedClick = { confirm, cancel, allowReload: true, change: true };
    observer.observe(document.documentElement, { childList: true, characterData: true, subtree: true,
      attributes: true, attributeFilter: ['class', 'style', 'hidden'] });
  }

  function offerLogin(trigger: Element, gesture: SubmitGesture, event?: MouseEvent | SubmitEvent) {
    if (document.hidden || !navigator.userActivation.isActive || !inSameOriginFrames()) return;
    const change = passwordChangePlan(trigger, gesture);
    if (change) {
      passwordSubmitted?.();
      if (gesture === 'enter') loginEnterHeld = true;
      const scope = submissionOwner(change.password);
      if (grant && reminderRegion === scope && (grant.expiresAt === null || grant.expiresAt > Date.now())) {
        watchPasswordChange(change, grant.vaultId);
      } else {
        void checkReminder(change.password)?.then(() => {
          if (grant && reminderRegion === scope && !document.hidden && change.password.isConnected)
            watchPasswordChange(change, grant.vaultId);
        });
      }
      return;
    }
    const plan = submittedLoginPlan(trigger, gesture);
    if (!plan?.username || !plan.password || plan.destinations.some(origin => origin !== location.origin)) return;
    if (plan.username.value.trim() && plan.password.value) passwordSubmitted?.();
    if (gesture === 'enter') loginEnterHeld = true;
    const click = event instanceof MouseEvent ? event : undefined;
    const action = event instanceof SubmitEvent ? event.submitter : gesture === 'click' ? trigger : undefined;
    const scope = submissionOwner(plan.password);
    if (reminderRegion === scope && grant && (grant.expiresAt === null || grant.expiresAt > Date.now())) {
      sendLogin(plan.username, plan.password, grant.vaultId, { click, action, waitForDismissal: plan.waitForDismissal });
      return;
    }
    // A prefilled login may be submitted without either field receiving focus.
    void checkReminder(plan.username)?.then(() => {
      if (!grant || reminderRegion !== scope || (grant.expiresAt !== null && grant.expiresAt <= Date.now())
        || document.hidden || !navigator.userActivation.isActive || !inSameOriginFrames()) return;
      const current = submittedLoginPlan(trigger, gesture);
      if (current?.username && current.password && samePlan(plan, current)) {
        sendLogin(current.username, current.password, grant.vaultId, { click, action, waitForDismissal: current.waitForDismissal });
      }
    });
  }

  function sendLogin(account: HTMLInputElement, secret: HTMLInputElement, vaultId: string,
    { click, action, waitForDismissal }: { click?: MouseEvent; action?: Element | null; waitForDismissal?: boolean }) {
    const { value: username } = account;
    const { value: password } = secret;
    if (!username.trim() || username.length > 1024 || !password || password.length > 64_000) return;
    const prior = new WeakSet(verificationFields());
    let region = secret.form ?? secret.parentElement;
    while (region && !region.contains(account)) region = region.parentElement;
    function send() {
      submittedRegion = region ? new WeakRef(region) : undefined;
      submittedAction = action ? new WeakRef(action) : undefined;
      existingChallenges = prior;
      awaitingVerification = false;
      loginNavigationUntil = Date.now() + 90_000;
      void browser.runtime.sendMessage({ channel: pageChannel, type: 'submitted-login', target: { vaultId, username, password } })
        .catch(() => undefined);
    }
    if (!waitForDismissal && (!click || !secret.form)) { send(); return; }
    if (!region) return;
    // A scripted login may still be rejected while its credential fields remain visible.
    const container = region;
    const confirm = () => {
      if ((!waitForDismissal && !click?.defaultPrevented) || document.hidden) return;
      if (scriptedClick?.verification && !signedInPage()) return;
      cancel();
      send();
    };
    const observer = new MutationObserver(() => {
      if (container.isConnected && (account.checkVisibility() || secret.checkVisibility())) return;
      const challenge = verificationFields().find(field => !prior.has(field));
      if (challenge && scriptedClick) {
        const step = challenge.form ?? challenge.closest<HTMLElement>('[role="form"], [role="dialog"], section') ?? challenge.parentElement;
        if (!step || step === document.body || loginRejected(step)) cancel();
        else scriptedClick.verification = step;
        return;
      }
      confirm();
    });
    const cancel = () => { observer.disconnect(); clearTimeout(expiry); scriptedClick = undefined; };
    const expiry = window.setTimeout(cancel, 90_000);
    scriptedClick?.cancel();
    scriptedClick = { confirm, cancel, allowReload: waitForDismissal };
    observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style', 'hidden'] });
  }

  function loginPending() {
    const challenge = verificationFields().some(field => !existingChallenges?.has(field));
    if (challenge) awaitingVerification = true;
    if (awaitingVerification) return challenge || !signedInPage();
    const region = submittedRegion?.deref();
    if (!region?.isConnected || !region.checkVisibility()) return false;
    // Only the action used to sign in is relevant. A disabled alternative can remain beside it.
    const action = submittedAction?.deref();
    if (action?.isConnected && action.closest(':disabled, [disabled], [aria-disabled="true"], [aria-busy="true"], .disabled, .is-disabled')
      && action.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return true;
    const scope = region.closest('form, [role="form"]') ?? region.parentElement ?? region;
    if (region.closest('[aria-busy="true"]')) return true;
    return [...scope.querySelectorAll('button, input[type=submit], input[type=button], [role=button], [role=status]')].some(el => {
      const label = el instanceof HTMLInputElement ? el.value : el.textContent;
      return (el.getAttribute('aria-busy') === 'true'
        || /^(?:正在登录|登录中|验证中|正在验证|logging in|signing in)[.…\s]*$/i.test(label?.trim() ?? ''))
        && el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
    });
  }

  function loginRejected(region = submittedRegion?.deref()) {
    const selector = '[role="alert"], [role="status"], [aria-live], [class*="error" i], [id*="error" i], [data-test="error"], '
      + '[class*="tips" i], [class*="message" i], [class*="msg" i], [class*="warn" i], [class*="toast" i]';
    const root = region?.getRootNode();
    const errors = [...document.querySelectorAll<HTMLElement>(selector)];
    if (root instanceof ShadowRoot) errors.push(...root.querySelectorAll<HTMLElement>(selector));
    return errors.some(el => {
      const owner = el.closest('form, [role="form"]');
      if (owner && region?.isConnected && region !== document.body && !owner.contains(region) && !region.contains(owner)) return false;
      if (el.closest('[hidden], [aria-hidden="true"]') || !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
      const text = el.innerText?.trim() ?? '';
      if (/(?:密码|[账帐][户号]|用户名|手机号码?|登录|验证码|校验码|动态码).{0,18}(?:不正确|错误|有误|不对|不匹配|不一致|失败|不符合|不存在|已过期|已失效|已锁定)/.test(text)
        || /^(?:该|当前|您的?)?(?:手机号码?|[账帐][户号]|用户名|邮箱)(?:尚|还)?未注册(?:$|[，。！、,.!\s])/.test(text)
        || /请(?:先)?(?:勾选|阅读并同意|同意).{0,16}(?:协议|条款|政策)/.test(text)
        || /(?:invalid|incorrect|wrong)\s+(?:username|email|password|credentials|verification code|captcha)|(?:password|credentials).{0,24}(?:incorrect|invalid|do(?:es)? not match)/i.test(text)) return true;
      // A validation error on the password form differs from a prompt on the next MFA screen.
      return /请(?:先)?(?:完成(?:安全|滑块|人机)验证|拖动滑块完成验证|输入(?:图形|图片)验证码)/.test(text)
        && !!region?.isConnected && !!region.querySelector('input[type="password" i], input[autocomplete~="current-password" i]');
    });
  }

  const navigation = (window as Window & { navigation?: EventTarget }).navigation;
  navigation?.addEventListener('navigate', event => {
    if (!event.isTrusted || window !== window.top) return;
    const nav = event as LoginNavigateEvent;
    if (nav.destination.sameDocument) return;
    if (scriptedClick && (['push', 'replace'].includes(nav.navigationType) || nav.navigationType === 'reload' && scriptedClick.allowReload)
      && (!nav.userInitiated || (scriptedClick.change && nav.formData)) && nav.downloadRequest == null
      && nav.destination.url.startsWith('https://')) scriptedClick.confirm();
    if (loginNavigationUntil <= Date.now()) return;
    loginNavigationUntil = 0;
    if (!['push', 'replace'].includes(nav.navigationType) || nav.downloadRequest != null
      || (nav.userInitiated && !nav.formData)) return;
    const destination = new URL(nav.destination.url);
    if (destination.protocol === 'https:') void browser.runtime.sendMessage({
      channel: pageChannel, type: 'login-navigation', target: destination.origin,
    }).catch(() => undefined);
  });

  function position(frame: HTMLIFrameElement, plan: FieldPlan, contentHeight: number) {
    const rect = plan.trigger.getBoundingClientRect();
    const viewport = window.visualViewport;
    const left = viewport?.offsetLeft ?? 0;
    const top = viewport?.offsetTop ?? 0;
    const right = left + (viewport?.width ?? innerWidth);
    const bottom = top + (viewport?.height ?? innerHeight);
    if (rect.bottom < top || rect.top > bottom || rect.right < left || rect.left > right) { close(); return; }
    const width = Math.max(1, Math.min(332, right - left - 16));
    const x = Math.max(left + 8, Math.min(rect.left, right - width - 8));
    let belowStart = rect.bottom + 5;
    let belowEnd = bottom - 8;
    let aboveStart = top + 8;
    let aboveEnd = rect.top - 5;
    if (plan.use === 'login') {
      const other = (plan.trigger === plan.password ? plan.username : plan.password)?.getBoundingClientRect();
      if (other && other.left < x + width && other.right > x) {
        if (other.top < Math.min(belowEnd, belowStart + contentHeight) && other.bottom > belowStart) {
          if (belowEnd - other.bottom > other.top - belowStart) belowStart = other.bottom + 5;
          else belowEnd = other.top - 5;
        }
        if (other.bottom > Math.max(aboveStart, aboveEnd - contentHeight) && other.top < aboveEnd) {
          if (other.top - aboveStart > aboveEnd - other.bottom) aboveEnd = other.top - 5;
          else aboveStart = other.bottom + 5;
        }
      }
    }
    const below = belowEnd - belowStart;
    const above = aboveEnd - aboveStart;
    const down = below >= contentHeight || below >= above;
    const height = Math.max(1, Math.min(contentHeight, down ? below : above));
    frame.style.width = width + 'px';
    frame.style.height = height + 'px';
    frame.style.left = x + 'px';
    frame.style.top = (down ? belowStart : Math.max(top + 8, aboveEnd - height)) + 'px';
  }

  function positionChooser() {
    positionFieldIcon();
    if (chooser && prepared) position(chooser, prepared.plan, chooserHeight);
  }

  function removeFieldIcon() {
    iconSize.disconnect();
    icon?.remove();
    icon = undefined;
    iconField = undefined;
  }

  function positionFieldIcon() {
    if (!icon || !iconField) return;
    const rect = iconField.getBoundingClientRect();
    if (!iconField.isConnected || !rect.width || !rect.height) { removeFieldIcon(); return; }
    const size = Math.min(24, rect.height, rect.width / 3);
    const rtl = getComputedStyle(iconField).direction === 'rtl';
    const inset = Math.min(4, (rect.width - size) / 4);
    const x = rtl ? rect.left + inset : rect.right - size - inset;
    icon.style.visibility = size >= 12 ? 'visible' : 'hidden';
    icon.style.width = icon.style.height = size + 'px';
    icon.style.left = x + 'px';
    icon.style.top = rect.top + (rect.height - size) / 2 + 'px';
  }

  function showFieldIcon(field: HTMLInputElement) {
    if (iconField === field && icon?.isConnected) { positionFieldIcon(); return; }
    removeFieldIcon();
    const button = document.createElement('button');
    button.type = 'button';
    button.tabIndex = -1;
    button.title = 'KeyFold 网页填充（Alt+↓）';
    button.setAttribute('aria-label', '打开 KeyFold 网页填充候选');
    button.setAttribute('aria-haspopup', 'dialog');
    button.style.cssText = 'all:initial;position:fixed;z-index:2147483646;box-sizing:border-box;display:grid;place-items:center;cursor:pointer;border:1px solid #aaa69c;border-radius:7px;background:#f3f0e8;color:#302f2b;';
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 32 32');
    svg.setAttribute('width', '16');
    svg.setAttribute('height', '16');
    svg.setAttribute('aria-hidden', 'true');
    svg.style.pointerEvents = 'none';
    const path = document.createElementNS(svg.namespaceURI, 'path');
    path.setAttribute('d', 'M3 8.5 18.8 2.6 28 6.3l-15.8 6.1ZM3 11.2l9.2 3.8L29 8.6v13c0 1.1-.7 2.1-1.7 2.5L12 30l-7.5-3.1A2.4 2.4 0 0 1 3 24.7ZM9.7 17.4a3.4 3.4 0 1 0 2.8 5.4h4.1V25h2.8v-2.2h2.1v-2.5h2v-2.1H13a3.4 3.4 0 0 0-3.3-.8Z');
    path.setAttribute('fill-rule', 'evenodd');
    path.setAttribute('fill', 'currentColor');
    svg.append(path);
    button.append(svg);
    button.addEventListener('mousedown', event => { if (event.isTrusted) event.preventDefault(); });
    button.addEventListener('click', event => {
      if (!event.isTrusted) return;
      const plan = fieldPlan(field);
      if (plan) void open(plan, 'button');
    });
    icon = button;
    iconField = field;
    document.documentElement.append(button);
    iconSize.observe(field);
    positionFieldIcon();
  }

  window.addEventListener('message', event => {
    if (!chooser || !prepared || event.source !== chooser.contentWindow || event.origin !== extensionOrigin
      || event.data?.type !== chooserSizeMessage || !Number.isFinite(event.data.height)) return;
    chooserHeight = Math.min(320, Math.max(52, Math.ceil(event.data.height)));
    positionChooser();
    if (!chooser) return;
    chooser.style.opacity = '1';
    chooser.style.pointerEvents = 'auto';
  });

  async function open(plan: FieldPlan, activation: 'focus' | 'keyboard' | 'button' = 'focus') {
    if (!suggestions || chooserMode === 'off') return;
    if (activation === 'focus' && prepared?.mode === 'chooser' && prepared.plan.trigger === plan.trigger && proposal(prepared.target.token)) return;
    const target = prepare(plan, 'chooser');
    const request = generation;
    try {
      const response = await browser.runtime.sendMessage({ channel: pageChannel, type: 'arm', target }) as { ok: boolean; data?: string } | undefined;
      if (!suggestions || request !== generation) return;
      if (!response?.ok || !response.data || !proposal(target.token)) { close(); return; }
      const iframe = document.createElement('iframe');
      iframe.src = `${browser.runtime.getURL('/chooser.html')}${activation === 'focus' ? '' : `?${activation}=1`}`;
      iframe.addEventListener('load', () => {
        // Keep the one-time intent out of the page-readable iframe URL.
        if (chooser === iframe && proposal(target.token)) {
          iframe.contentWindow?.postMessage({ type: chooserTokenMessage, token: response.data }, extensionOrigin);
        }
      }, { once: true });
      iframe.title = 'KeyFold 本站选项';
      iframe.referrerPolicy = 'no-referrer';
      iframe.style.cssText = 'all:initial;position:fixed;z-index:2147483647;opacity:0;pointer-events:none;border:0;border-radius:12px;box-shadow:0 5px 18px #172c2133;color-scheme:light dark;';
      chooserHeight = 100;
      chooser = iframe;
      positionChooser();
      if (!chooser) return;
      document.documentElement.append(iframe);
      if (activation === 'keyboard') iframe.focus({ preventScroll: true });
    } catch { if (request === generation) close(); }
  }

  function onClick(event: MouseEvent) {
    if (!event.isTrusted || event.target === icon || continuesVerification(event)) return;
    scriptedClick?.cancel();
    loginNavigationUntil = 0;
    if (!embedded && event.button === 0) onCustomSubmit(event);
    const field = eventField(event);
    if (field) { if (!embedded) checkReminder(field); showField(field, true); }
    else {
      close();
      removeFieldIcon();
      if (event.button === 0) watchForAutomaticFill();
    }
  }

  function onKey(event: KeyboardEvent) {
    if (!event.isTrusted || continuesVerification(event)) return;
    scriptedClick?.cancel();
    if (!event.repeat) loginNavigationUntil = 0;
    if (!embedded && event.key === 'Enter' && !event.repeat && !event.isComposing) {
      const field = eventField(event);
      if (field && field === activeInput() && (field.type === 'password' || fieldRole(field) === 'password')) onCustomSubmit(event);
    }
    if (event.key === 'Escape' || event.key === 'Tab') close();
    if (event.key === 'ArrowDown' && event.altKey && chooserMode !== 'off') {
      const plan = fieldPlan(eventField(event));
      if (!plan) return;
      event.preventDefault();
      void open(plan, 'keyboard');
    }
  }

  function onKeyUp(event: KeyboardEvent) {
    if (!event.isTrusted) return;
    if (event.key === 'Tab') showField(eventField(event), true);
    if (event.key === 'Enter' && loginEnterHeld) {
      loginEnterHeld = false;
      void browser.runtime.sendMessage({ channel: pageChannel, type: 'login-enter-released' }).catch(() => undefined);
    }
  }

  browser.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id !== browser.runtime.id || sender.tab || message?.channel !== pageChannel) return;
    if (message.type === 'show-save-card') {
      const allowed = window === window.top && !document.hidden && location.origin === message.origin && message.expiresAt > Date.now();
      if (allowed) showSaveCard(message.token, message.expiresAt);
      respond(allowed);
    }
    if (message.type === 'close-save-card') closeSaveCard(message.token);
    if (message.type === 'retry-auto-fill') {
      if (message.navigation) close();
      watchForAutomaticFill(true);
      restoreSaveCard();
    }
    if (message.type === 'login-feedback') {
      if (loginRejected(message.change ? document.body : undefined)) respond('rejected');
      else if (!message.change && loginPending()) respond('pending');
      else respond(loginEnterHeld ? 'enter-held' : 'ready');
    }
    if (message.type === 'forget-reminder') forgetForm();
    if (message.type === 'settings') reloadPreferences();
    if (message.type === 'declares-frame') {
      respond(!framed && [...document.querySelectorAll('iframe')].filter(frame => frame.src === message.src).length === 1);
      return;
    }
    if (message.type === 'check-frame-clip') {
      void visibleFrameClip(message.src).then(respond, () => respond(false));
      return true;
    }
    if (message.type === 'inspect') {
      const plan = !document.hidden && (embedded || inSameOriginFrames()) ? fillablePlan(findLoginPlan()) : undefined;
      if (plan && framed) {
        void visibleEmbeddedForm(plan, message.clipVisible === true).then(visible => {
          const current = visible && !document.hidden ? fillablePlan(findLoginPlan()) : undefined;
          respond(current && samePlan(current, plan) ? prepare(current, 'inspection') : null);
        }, () => respond(null));
        return true;
      }
      respond(plan ? prepare(plan, 'inspection') : null);
    }
    if (message.type === 'check' || message.type === 'apply') {
      const reply = (visible: boolean) => {
        if (message.type === 'check') respond(visible && Boolean(confirmedPlan(message)));
        else if (!visible) respond({ applied: false });
        else void apply(message).then(respond, () => respond({ applied: false }));
      };
      if (framed) {
        void visibleEmbeddedForm(confirmedPlan(message), message.clipVisible === true).then(reply, () => reply(false));
        return true;
      }
      reply(true);
      return message.type === 'apply';
    }
    if (message.type === 'close' && prepared && message.token === prepared.target.token) {
      const trigger = prepared.plan.trigger;
      const returnFocus = document.activeElement === chooser;
      close();
      if (message.focus && returnFocus && trigger.isConnected) withoutFocusTrigger(() => trigger.focus({ preventScroll: true }));
    }
  });
  window.addEventListener('pagehide', () => {
    loginNavigationUntil = 0;
    loginEnterHeld = false;
    stopAutomaticFill();
    stopWatchingPassword();
    close();
    removeFieldIcon();
    closeSaveCard();
    forgetForm();
  });
  window.addEventListener('blur', () => {
    if (pendingPassword) close();
    loginEnterHeld = false;
    forgetForm();
  });
  window.addEventListener('focus', () => {
    if (!embedded) checkReminder(activeInput() ?? null);
    watchForAutomaticFill();
  });
  window.addEventListener('resize', positionChooser);
  window.addEventListener('scroll', positionChooser, true);
  window.visualViewport?.addEventListener('resize', positionChooser);
  window.visualViewport?.addEventListener('scroll', positionChooser);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { stopAutomaticFill(); close(); removeFieldIcon(); forgetForm(); }
    else { watchForAutomaticFill(); restoreSaveCard(); }
  });
  function restoreSaveCard() {
    if (window === window.top && !document.hidden) {
      void browser.runtime.sendMessage({ channel: pageChannel, type: 'restore-save-card' }).catch(() => undefined);
    }
  }
  window.addEventListener('pageshow', event => { if (event.persisted) restoreSaveCard(); });
  reloadPreferences();
  restoreSaveCard();
});
