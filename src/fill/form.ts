import { httpsOrigin } from '../vault/model';
import { activeInput, fillRoots, type FillRoot } from './dom';

type FieldUse = 'login' | 'generate';

export interface FieldPlan {
  use: FieldUse;
  username?: HTMLInputElement;
  password?: HTMLInputElement;
  confirmation?: HTMLInputElement;
  trigger: HTMLInputElement;
  destinations: string[];
  waitForDismissal?: boolean;
}

const loginWords = /log[ -]?in|sign[ -]?in|continue|next|登[录陆入]|下一步|继续/i;
const signInWords = /\blog[ -]?in\b|\bsign[ -]?in\b|登\s*[录陆入]/i;
const registrationWords = /sign[ _-]?up|register|create(?: an?)?(?: new)? account|(?:reset|change|update|set)(?: your)?[ _-]?password|注册|创建账[户号]|重置密码|修改密码|更改密码|设置密码/i;
const otpWords = /one[ _-]?time|verification|(?:sms|verify|auth|email|mobile|security|login)[ _-]?code|(?:^|[\s_.:-])(?:otp|totp|mfa|2fa|captcha|cvv2?|cvc2?|csc|pin)(?:[ _-]?code)?(?=$|[\s_.:-])|验证码|校验码|动态码|(?:动态|随机|短信|一次性)(?:密码|口令)|(?:sms|random|dynamic|one[ _-]?time)[ _-]?(?:pwd|password)|安全码|支付密码|交易密码/i;
const newWords = /new[ _-]?(?:password|passwd|pwd)|confirm|repeat|retype|新密码|确认密码|再次输入|(?:设置|设定|重置|修改)密码/i;
const userWords = /user(?:name|[ _-]?id)?|e[ -]?mail|account|login|(?:^|[\s_.:-])(?:phone|mobile)(?:[ _-]?(?:number|no))?(?=$|[\s_.:-])|手机号|用户名|邮箱|账号|帐号|QQ\s*号码?|微信号|会员名|登录名/i;
const unrelatedText = /password|passcode|\bpin\b|search|captcha|密码|验证码|搜索|邀请码/i;
const loginRegion = 'section, dialog, [role="dialog"], [role="form"]';
const submissionBoundary = 'form, [role="form"], dialog, [role="dialog"], main, article, aside, header, nav, [role="navigation"], footer';
const buttons = 'button, input[type="button"], input[type="submit"], [role="button"]';
const nonLoginContainers = 'nav, [role="navigation"], [form], [formaction], [role="link"], [role="tab"], [role="tablist"], [inert], [hidden], [aria-hidden="true"]';
const nonLoginActions = 'a, ' + nonLoginContainers;
const loginLabel = /^(?:(?:立即|安全)?登\s*[录陆入]|log\s*in|sign\s*in)$/i;
const nextLabel = /^(?:下一步|继续|next|continue)$/i;
const buttonClass = /(?:^|[\s_-])(?:btn|button|submit)(?:$|[\s_-])/i;
const otherActions = nonLoginActions + ', [disabled], [aria-disabled="true"]';

function reminderScope(element: Element): HTMLElement | null {
  if (element instanceof HTMLInputElement && element.form) return element.form;
  return element.closest<HTMLElement>('form, ' + loginRegion);
}

function visibleControl(element: Element): boolean {
  return !element.closest('[hidden], [inert], [aria-hidden="true"]')
    && element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
}

function visibleHeading(scope: Element) {
  return [...scope.querySelectorAll('h1,h2,h3,legend,[role="heading"]')].find(visibleControl)?.textContent?.trim();
}

function actionLabels(region: Element) {
  return [...region.querySelectorAll(buttons + ', legend')].filter(el =>
    visibleControl(el) && !el.closest('[role="tab"][aria-selected="false"]'))
    .map(el => el.getAttribute('aria-label') || (el instanceof HTMLInputElement ? el.value : el.textContent) || '');
}

function loginContext(element: Element): boolean {
  const scope = element.closest('form, section, dialog, [role="dialog"], [role="form"], main, article');
  const heading = scope && visibleHeading(scope) || document.title;
  return signInWords.test(heading) && !registrationWords.test(heading);
}

// Account-first screens may offer a passkey alongside an explicit username and a Next button.
// The only action here is to fill the identifier. Do not infer it from a generic email box.
function standaloneAccountStep(field: HTMLInputElement) {
  if (!field.autocomplete.toLowerCase().split(/\s+/).includes('username') || fieldRole(field) !== 'username'
    || !editable(field) || !loginContext(field) || unrelatedText.test(fieldLabel(field, false))) return;
  const owner = submissionOwner(field);
  for (let region = field.parentElement; region && region !== document.body && owner.contains(region); region = region.parentElement) {
    if (registrationHeading(region) || [...region.querySelectorAll('input')].some(other => other !== field
      && ['text', 'email', 'tel', 'password', 'number', 'search'].includes(other.type) && visibleField(other))) return;
    const next = [...region.querySelectorAll(buttons)].some(el => !el.closest(nonLoginActions)
      && submissionOwner(el) === owner && visibleControl(el)
      && nextLabel.test((el instanceof HTMLInputElement ? el.value : el.textContent)?.trim() ?? ''));
    if (!next) continue;
    if (actionLabels(region).some(label => registrationWords.test(label))) return;
    const plan = planFor(field, 'login');
    return plan?.username === field && !plan.password ? plan : undefined;
  }
}

// Only accept inert, button-like anchors. Never treat a destination link as a submit action.
function actionAnchor(anchor: HTMLAnchorElement): boolean {
  const href = anchor.getAttribute('href')?.trim();
  return !anchor.hasAttribute('target') && !anchor.hasAttribute('download')
    && (href === undefined || href === '#' || /^javascript:\s*(?:void\s*(?:\(0\)|0))?;?$/i.test(href))
    && (anchor.matches('[role="button"]') || buttonClass.test(anchor.className));
}

const disabledAction = ':disabled, [disabled], [aria-disabled="true"], .disabled, .is-disabled, [class*="-disabled" i], [class*="btn-disable" i]';

function isLoginButton(target: Element, region: HTMLElement, allowSubmit = false, forFill = false): boolean {
  const form = target.closest('form');
  if (!region.contains(target) || (form && form !== region) || target.closest(nonLoginContainers)
    || !target.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
  if (!forFill && (target.closest(disabledAction) || getComputedStyle(target).cursor === 'not-allowed')) return false;
  const anchor = target.closest('a');
  if (anchor && !actionAnchor(anchor)) return false;
  const control = anchor ?? target.closest(buttons);
  if (control && !region.contains(control)) return false;
  for (let el: Element | null = control ?? target; el && el !== region; el = el.parentElement) {
    const button = el.matches(buttons);
    if (!button && el !== anchor && !(el.matches('div, span') && (buttonClass.test(el.className)
      || getComputedStyle(el).cursor === 'pointer') && !el.querySelector('a, ' + buttons))) continue;
    const label = (el.getAttribute('aria-label') || (el instanceof HTMLInputElement ? el.value : el.textContent))?.trim() ?? '';
    if (loginLabel.test(label)) return forFill || !el.querySelector(disabledAction);
    if (form && el instanceof HTMLButtonElement && label === '企业登录' && loginContext(form)
      && /(?:^|[-_\s])login(?:[-_\s]|$)/i.test(el.className)) return forFill || !el.querySelector(disabledAction);
    // Branded labels such as "登录豆瓣" need a matching page title and submit container.
    if (anchor && /^登录[\u4e00-\u9fff]{2,6}$/.test(label) && document.title.trim() === label
      && anchor.parentElement?.matches('[class*="submit" i]')) return true;
    // An image-backed button may have no accessible label. Require a login-specific class and context.
    if (!label && el instanceof HTMLInputElement && el.type === 'button'
      && /(?:^|\s)login[-_]?(?:btn|button)(?:$|\s)/i.test(el.className) && loginContext(el)) return true;
    if (allowSubmit && button && /^(?:submit|提交)$/i.test(label) && loginContext(el)) return true;
    if (button || anchor) return false;
  }
  return false;
}

function hasLoginButton(region: HTMLElement, owner?: HTMLElement, allowSubmit = false, forFill = false): boolean {
  return Array.from(region.querySelectorAll(buttons + ', a, div, span')).some(el =>
    (owner ? submissionOwner(el) === owner : el.closest(loginRegion) === region) && isLoginButton(el, region, allowSubmit, forFill));
}

function fieldLabel(field: HTMLInputElement, includeAdjacent = true, includeId = true): string {
  const labels = Array.from(field.labels ?? [], label => label.textContent);
  const aria = field.getAttribute('aria-label');
  const root = field.getRootNode();
  const referenced = (root instanceof Document || root instanceof ShadowRoot)
    ? field.getAttribute('aria-labelledby')?.trim().split(/\s+/).map(id => root.getElementById(id)?.textContent?.trim()).filter(Boolean).join(' ') : undefined;
  const previous = field.previousElementSibling ?? field.parentElement?.previousElementSibling;
  const adjacent = includeAdjacent && !aria && !referenced && !field.placeholder && !labels.length && previous?.matches('label, span, div, p')
    && !previous.childElementCount ? previous.textContent?.trim() : undefined;
  return [aria, referenced, field.placeholder, field.name, includeId && field.id, ...labels, adjacent && adjacent.length <= 40 ? adjacent : ''].filter(Boolean).join(' ');
}

function hasCodeSender(field: HTMLInputElement) {
  // A mobile login can call its code "password" and put the only clue in the adjoining action.
  const action = field.nextElementSibling;
  if (!action?.matches('a, button, input[type="button"], [role="button"], span, div')
    || action.querySelector('input, textarea, select, form')) return false;
  const label = action.getAttribute('aria-label') || (action instanceof HTMLInputElement ? action.value : action.textContent);
  const sendsCode = /(?:获取|发送|重发).{0,6}(?:验证码|校验码|动态码|(?:短信|动态|随机|一次性)(?:密码|口令))|^(?:get|send|resend) (?:a |the )?(?:verification |sms )?code/i;
  const text = label?.trim().slice(0, 44) ?? '';
  // A countdown can replace the entire initial "获取验证码" label, also on a fresh page load.
  const resendTimer = /^(?:\d{1,3}\s*(?:s|秒)\s*后\s*(?:重新发送|重新获取|重发)|(?:重新发送|重新获取|重发)\s*[(（]?\s*\d{1,3}\s*(?:s|秒)\s*[)）]?)$/i;
  return (sendsCode.test(text) || resendTimer.test(text)
    || /(?:^|[\s_-])(?:get|send|resend)[-_]?(?:sms[-_]?)?(?:code|otp)(?:$|[\s_-])/i.test(action.className))
    && visibleControl(action);
}

export function fieldRole(field: HTMLInputElement): 'username' | 'password' | 'new' | 'otp' | 'other' {
  const tokens = field.autocomplete.toLowerCase().split(/\s+/);
  const currentPassword = (field.type === 'text' || field.type === 'password')
    && tokens.includes('current-password') && !tokens.includes('new-password');
  const label = fieldLabel(field, !currentPassword);
  if (tokens.some(token => token === 'one-time-code' || token.startsWith('cc-')) || otpWords.test(label)) return 'otp';
  const namedPassword = field.type === 'text' && !tokens.includes('username') && !tokens.includes('email')
    && /(?:^|[\s_.:-])(?:password|passwd|pwd)\d*(?=$|[\s_.:-])/i.test(field.name + ' ' + field.id);
  if ((field.type === 'password' || currentPassword || namedPassword) && hasCodeSender(field)) return 'otp';
  if (currentPassword) return field.type === 'password' && newWords.test(label) ? 'new' : 'password';
  if (field.type === 'password' || namedPassword) {
    if (tokens.includes('new-password')) return 'new';
    return newWords.test(label) ? 'new' : 'password';
  }
  if (['text', 'email', 'tel'].includes(field.type) && (tokens.includes('username') || tokens.includes('email') || field.type === 'email' || userWords.test(label))) return 'username';
  return 'other';
}

function visibleField(field: HTMLInputElement): boolean {
  if (!field.isConnected || field.type === 'hidden') return false;
  for (let element: Element | null = field; element;) {
    if (element.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
    const root = element.getRootNode();
    element = root instanceof ShadowRoot ? root.host : null;
  }
  if (!field.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
  const { width, height } = field.getBoundingClientRect();
  return width > 0 && height > 0;
}

function editable(field: HTMLInputElement): boolean {
  return !field.matches(':disabled') && !field.readOnly && visibleField(field);
}

function loginField(field: HTMLInputElement): boolean {
  // A locked account is still part of the login. It must match before filling its password.
  return visibleField(field) && ((!field.readOnly && !field.matches(':disabled')) || fieldRole(field) === 'username');
}

// Only a newly shown code challenge can be a second step. Exclude checks such as payment card fields.
export function verificationFields(): HTMLInputElement[] {
  return [...document.querySelectorAll('input')].filter(field => ['text', 'tel', 'number', 'password'].includes(field.type)
    && fieldRole(field) === 'otp' && !field.autocomplete.toLowerCase().split(/\s+/).some(token => token.startsWith('cc-'))
    && !/(?:^|[\s_.:-])(?:cvv2?|cvc2?|csc)(?=$|[\s_.:-])|支付密码|交易密码/i.test(fieldLabel(field)) && visibleField(field));
}

function imageChallenge(field: HTMLInputElement): boolean {
  const label = fieldLabel(field);
  return field.type === 'text' && !field.autocomplete.toLowerCase().split(/\s+/).includes('one-time-code')
    && /(?:^|\s)(?:captcha|(?:图片|图形|图像)?验证码)(?:$|\s)/i.test(label)
    && !/短信|邮箱|邮件|动态|\b(?:otp|totp|sms|mfa|2fa)\b/i.test(label)
    && !!field.parentElement?.querySelector('img')?.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
}

const registrationPath = /(?:^|\/)(?:register|registration|sign[-_]?up|password\/(?:reset|change)|(?:reset|change)[_-]?password)(?:$|[/.])/i;

function destinationsFor(form: HTMLFormElement | null, login = false): string[] | undefined {
  if (!form) return [location.origin];
  const destinations = [form.getAttribute('action') || ''];
  // Image submit buttons, even ones linked with form="...", are omitted from form.elements.
  const root = form.getRootNode();
  const images = root instanceof Document || root instanceof ShadowRoot
    ? [...root.querySelectorAll<HTMLInputElement>('input[type="image" i][formaction]')].filter(input => input.form === form) : [];
  for (const control of [...form.elements, ...images]) {
    if (control instanceof HTMLElement && control.hasAttribute('formaction')) destinations.push(control.getAttribute('formaction') || '');
  }
  const origins = new Set<string>();
  for (const destination of destinations) {
    try {
      const url = new URL(destination || location.href, document.baseURI);
      // A registration or password-reset destination outweighs a misleading sign-in label.
      if (login && destination && registrationPath.test(url.pathname)) return undefined;
      const origin = httpsOrigin(url.href);
      if (!origin) return undefined;
      origins.add(origin);
    } catch { return undefined; }
  }
  return [...origins].sort();
}

export function inSameOriginFrames(): boolean {
  if (location.protocol !== 'https:' || window.origin !== location.origin || !document.documentElement) return false;
  try {
    for (let frame: Window = window; frame.parent !== frame; frame = frame.parent) {
      if (frame.parent.location.origin !== location.origin) return false;
    }
    return true;
  } catch { return false; }
}

export function planFor(trigger: HTMLInputElement, use: FieldUse, reminderRegion?: HTMLElement): FieldPlan | undefined {
  if (!editable(trigger)) return undefined;
  const form = trigger.form;
  if (!form && use === 'login' && !inSameOriginFrames()) return embeddedPanel(trigger);
  const scope = form ?? reminderRegion ?? trigger.closest<HTMLElement>(loginRegion);
  if (use === 'login' && scope && registrationHeading(scope)) return;
  if (!form && !reminderRegion && use === 'login') {
    const owner = submissionOwner(trigger);
    const group = submittedGroup(trigger, owner, true);
    if (group) {
      if (registrationHeading(group.region)) return;
      const plan = planFields(trigger, use, group.fields, false, group.region);
      if (!plan?.username || !plan.password || !hasSeparateAccountAction(plan.username, plan.password, owner)) return plan;
      return trigger === plan.password ? { ...plan, username: undefined } : undefined;
    } else if (registrationPanel(trigger, owner)) return;
  }
  const root = trigger.getRootNode();
  const fields = (form ? Array.from(form.elements) : Array.from((scope ?? (root instanceof ShadowRoot ? root : document)).querySelectorAll('input')))
    .filter((field): field is HTMLInputElement => field instanceof HTMLInputElement && field.form === form
      && (form || (reminderScope(field) === scope && submissionOwner(field) === submissionOwner(trigger)))
      && (use === 'login' ? loginField(field) : editable(field)));
  return planFields(trigger, use, fields, !!reminderRegion);
}

// Embedded sign-in widgets often disable the submit button until consent or input.
function embeddedPanel(trigger: HTMLInputElement): FieldPlan | undefined {
  const owner = submissionOwner(trigger);
  for (let panel = trigger.parentElement; panel && owner.contains(panel); panel = panel.parentElement) {
    const actions = [...panel.querySelectorAll(buttons)].filter(el => el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }));
    const labels = actions.map(el => (el instanceof HTMLInputElement ? el.value : el.textContent)?.trim() ?? '');
    if (!labels.some(label => loginLabel.test(label))) continue;
    if (registrationHeading(panel) || labels.some(label => registrationWords.test(label))) return;
    const fields = [...panel.querySelectorAll('input')].filter(el => editable(el) && !['checkbox', 'radio', 'submit', 'button'].includes(el.type));
    const [username, password] = fields;
    if (fields.length !== 2 || !username || !password || username.form || password.form
      || submissionOwner(username) !== owner || submissionOwner(password) !== owner
      || password.type !== 'password' || fieldRole(password) !== 'password'
      || !['text', 'email', 'tel'].includes(username.type) || unrelatedText.test(fieldLabel(username))) return;
    const role = fieldRole(username);
    if (role !== 'username' && !(role === 'other' && password.autocomplete.split(/\s+/).includes('current-password'))) return;
    if (trigger !== username && trigger !== password) return;
    return { use: 'login', username, password, trigger, destinations: [location.origin] };
  }
}

// A few existing-account forms set autocomplete="new-password" to suppress browser suggestions.
// Only correct that hint for a single pair with an explicit sign-in action and independent evidence.
function currentPasswordHint(password: HTMLInputElement, region: HTMLElement): boolean {
  const label = fieldLabel(password);
  if (password.type !== 'password' || registrationWords.test(label)
    || !password.autocomplete.toLowerCase().split(/\s+/).includes('new-password')
    || registrationHeading(region) || registrationWords.test(document.title)
    || registrationWords.test((password.form?.id ?? '') + ' ' + (password.form?.name ?? ''))
    || !hasLoginButton(region, submissionOwner(password), false, true)) return false;
  if (actionLabels(region).some(text => registrationWords.test(text))) return false;
  const controls = password.form ? [...password.form.elements] : [...region.querySelectorAll('input')];
  if (controls.some(el => el instanceof HTMLInputElement && el !== password && el.form === password.form
    && passwordControl(el) && visibleField(el))) return false;
  const hasText = (selector: string, pattern: RegExp) => [...region.querySelectorAll(selector)].some(el =>
    pattern.test(el.textContent?.trim() ?? '') && visibleControl(el));
  const recovery = hasText('a, button, span, div', /^(?:忘记密码|找回密码|forgot (?:your )?password)[?？]?$/i);
  if (newWords.test(label)) {
    // A generated ID can repeat the site's misleading autocomplete hint. Never override a
    // new-password name, prompt or label, even if a login tab happens to be visible nearby.
    return !password.form && /[-_]newpassword$/i.test(password.id) && !newWords.test(fieldLabel(password, true, false))
      && loginContext(password) && recovery && hasText('label, span', /^记住密码$/)
      && hasText('[aria-selected="true"], .active, .is-active', /^(?:账号|帐号|密码)登录$/);
  }
  return loginContext(password) || /登录密码|login[ _-]?password/i.test(label) || recovery;
}

function planFields(trigger: HTMLInputElement, use: FieldUse, fields: HTMLInputElement[], strict: boolean,
  region: HTMLElement | null = trigger.form, clicked = false): FieldPlan | undefined {
  const form = trigger.form;
  const challenges = fields.filter(field => fieldRole(field) === 'otp');
  const usernames = fields.filter((field) => fieldRole(field) === 'username');
  const explicit = usernames.filter((field) => field.autocomplete.toLowerCase().split(/\s+/).includes('username'));
  let username = usernames.includes(trigger) ? trigger : explicit.length === 1 ? explicit[0] : usernames.length === 1 ? usernames[0] : undefined;
  if (strict && usernames.length && !username) return undefined;
  const passwords = fields.filter(field => fieldRole(field) === 'password');
  const newPasswords = fields.filter(field => fieldRole(field) === 'new');
  const destinations = destinationsFor(form, use === 'login');
  if (!destinations) return undefined;
  if (use === 'generate') {
    if (!newPasswords.includes(trigger) || newPasswords.length > 2) return undefined;
    return { use, username, password: trigger, confirmation: newPasswords.find((field) => field !== trigger), trigger, destinations };
  }
  if (region && usernames.length === 1 && !challenges.length && !passwords.length && newPasswords.length === 1
    && currentPasswordHint(newPasswords[0]!, region)) passwords.push(newPasswords.pop()!);
  // Ignore a stale form identifier only when a login action and context agree. Never ignore its actual labels.
  const confirmedLogin = form && registrationWords.test(form.id + ' ' + form.getAttribute('name')) && loginContext(form)
    && (clicked || (usernames.length === 1 && passwords.length === 1 && /登录|login/i.test(fieldLabel(usernames[0]!))
      && hasLoginButton(form, form, false, true)));
  const description = form && [confirmedLogin ? '' : form.id, confirmedLogin ? '' : form.getAttribute('name'), form.getAttribute('aria-label'),
    ...actionLabels(form)].join(' ');
  const password = passwords[0];
  // Only ignore a combined action when the fields independently indicate an existing account.
  const existingLogin = usernames.length === 1 && password && (password.autocomplete.split(/\s+/).includes('current-password')
    || /登录密码|login[ _-]?password/i.test(fieldLabel(password)));
  const loginDescription = existingLogin ? description?.replace(/注册\s*[\/／]\s*登录|登录\s*[\/／]\s*注册/g, '登录') : description;
  if (newPasswords.length > 0 || passwords.length > 1 || (loginDescription && registrationWords.test(loginDescription))) return undefined;
  if (password && form && !usernames.length && !challenges.length && (signInWords.test(description || '') || password.autocomplete.split(/\s+/).includes('current-password'))) {
    const preceding = fields.slice(0, fields.indexOf(password)).filter(field => ['text', 'tel'].includes(field.type)
      && fieldRole(field) === 'other' && !unrelatedText.test(fieldLabel(field)));
    if (preceding.length === 1) username = preceding[0];
  }
  if (challenges.length) {
    // A temporarily read-only password can become editable on focus. Keep only the explicit account choice.
    const delayed = !strict && !password && explicit.includes(trigger) && form && Array.from(form.elements).some(field =>
      field instanceof HTMLInputElement && field.readOnly && field.type === 'password' && visibleField(field) && fieldRole(field) === 'password');
    if ((!password && !delayed) || (strict && (challenges.length !== 1 || !username || !imageChallenge(challenges[0]!)))) return;
  }
  if (trigger !== username && trigger !== password) return undefined;
  if (!password && !explicit.includes(trigger)) {
    const namedStep = form && usernames.length === 1 && [form.id, form.getAttribute('name')].some(name =>
      /^(?:login|sign[-_]?in)[-_]?form$/i.test(name ?? '')) && actionLabels(form).some(label => nextLabel.test(label.trim()));
    if (!namedStep && !(description && (signInWords.test(description) || (loginWords.test(description) && loginContext(trigger))))) return;
  }
  return { use, username, password, trigger, destinations, ...(!form && challenges.length > 0 && { waitForDismissal: true }) };
}

function registrationHeading(scope: Element) {
  return registrationWords.test(visibleHeading(scope) ?? '');
}

function registrationPanel(trigger: HTMLInputElement, owner: HTMLElement): boolean {
  for (let region = trigger.parentElement; region && owner.contains(region); region = region.parentElement) {
    const actions = [...region.querySelectorAll(buttons)].filter(el => submissionOwner(el) === owner && !el.closest(nonLoginActions)
      && el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }));
    if (!actions.length) continue;
    return registrationHeading(region) || actions.some(el => registrationWords.test(
      el.getAttribute('aria-label') || (el instanceof HTMLInputElement ? el.value : el.textContent) || ''));
  }
  return false;
}

function passwordControl(field: HTMLInputElement) {
  return field.type === 'password' || (field.type === 'text' && field.autocomplete.split(/\s+/).includes('current-password'));
}

function reminderPlan(scope: HTMLElement): FieldPlan | undefined {
  const native = scope instanceof HTMLFormElement;
  if (!native && registrationHeading(scope)) return undefined;
  const fields = native ? Array.from(scope.elements) : Array.from(scope.querySelectorAll('input'));
  const password = fields.find((field): field is HTMLInputElement => field instanceof HTMLInputElement
    && passwordControl(field) && reminderScope(field) === scope && editable(field) && fieldRole(field) !== 'otp');
  return password && planFor(password, 'login', scope);
}

export function submissionOwner(element: Element): HTMLElement {
  if ((element instanceof HTMLInputElement || element instanceof HTMLButtonElement) && element.form) return element.form;
  return element.closest<HTMLElement>(submissionBoundary) ?? document.body;
}

function submittedGroup(anchor: Element, owner: HTMLElement, forFill = false) {
  for (let region = anchor.parentElement; region && owner.contains(region); region = region.parentElement) {
    const fields = Array.from(region.querySelectorAll('input')).filter(field => submissionOwner(field) === owner && loginField(field));
    const password = fields.find(passwordControl);
    if (password && fields.some(field => fieldRole(field) === 'username') && hasLoginButton(region, owner, true, forFill)) {
      return { region, password, fields };
    }
  }
}

function hasSeparateAccountAction(username: HTMLInputElement, password: HTMLInputElement, owner: HTMLElement) {
  let branch: HTMLElement = username;
  while (branch.parentElement && !branch.parentElement.contains(password)) branch = branch.parentElement;
  return Array.from(branch.querySelectorAll(buttons)).some(control => submissionOwner(control) === owner
    && control.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && !isLoginButton(control, branch));
}

export type SubmitGesture = 'submit' | 'click' | 'enter';

export function passwordChangePlan(trigger: Element, gesture: SubmitGesture) {
  const control = gesture === 'click' ? trigger.closest(buttons) : trigger;
  if (!control || (gesture === 'click' && control.closest(otherActions))) return;
  if (gesture === 'click') {
    const label = control instanceof HTMLInputElement ? control.value : control.textContent;
    if (!/^(?:保存|提交|确认|确定|完成|修改|更新|重置|更改|设置|save|submit|confirm|update|change|reset)(?:\s*(?:新?密码|password|changes))?$/i.test(label?.trim() ?? '')) return;
  }
  const form = control instanceof HTMLFormElement ? control
    : control instanceof HTMLInputElement || control instanceof HTMLButtonElement ? control.form : control.closest('form');
  if (form && (form.matches(':invalid') || destinationsFor(form)?.every(origin => origin === location.origin) !== true)) return;
  const scope = form ?? control.closest('section, dialog, [role="form"], [role="dialog"], main') ?? document.body;
  const fields = (form ? Array.from(form.elements) : [...scope.querySelectorAll('input')])
    .filter((el): el is HTMLInputElement => el instanceof HTMLInputElement && el.form === form && editable(el));
  const secrets = fields.filter(field => field.type === 'password' && fieldRole(field) !== 'otp');
  if (!secrets.length || secrets.length > 3) return;
  const description = [form?.id, scope.querySelector('h1,h2,h3,legend,[role="heading"]')?.textContent,
    ...[...scope.querySelectorAll(buttons)].map(el => el instanceof HTMLInputElement ? el.value : el.textContent)].join(' ');
  if (/注册|创建账号|register|sign[ -]?up|create account/i.test(description)) return;
  const change = /(?:修改|更改|更新|重置|设置)密码|(?:change|update|reset)[ _-]?password/i.test(description);
  const first = secrets[0]!;
  const hasCurrent = first.autocomplete.split(/\s+/).includes('current-password')
    || /(?:原有?|旧|当前)密码|(?:old|current|previous)[ _-]?(?:password|pwd|pass)/i.test(fieldLabel(first))
    || (secrets.length === 3 && change && fieldRole(first) !== 'new');
  const current = hasCurrent ? first : undefined;
  const fresh = current ? secrets.slice(1) : secrets;
  const password = fresh[0];
  if (!password || fresh.length > 2 || (!current && !change)
    || (fieldRole(password) !== 'new' && !(change && current))
    || !password.value || password.value.length > 64_000 || fresh.some(field => field.value !== password.value)
    || (current && (!current.value || current.value === password.value))) return;
  const accounts = fields.filter(field => fieldRole(field) === 'username' && field.value.trim());
  if (accounts.length > 1) return;
  return { scope, current, password, username: accounts[0]?.value ?? '' };
}

export function scriptedSubmitForm(target: Element) {
  const button = target.closest('button, input');
  if (!(button instanceof HTMLButtonElement || button instanceof HTMLInputElement) || button.type !== 'submit') return;
  const form = button.form;
  if (form && !form.matches(':invalid') && !registrationHeading(form) && isLoginButton(target, form)) return form;
}

function afterDismissal(plan: FieldPlan | undefined): FieldPlan | undefined {
  return plan && { ...plan, waitForDismissal: true };
}

// Some panels render their button immediately after the form (occasionally inside a wrapper).
// Require a single, action-less sibling form and keep the credentials pending until it leaves.
function adjacentLoginForm(trigger: Element, owner: HTMLElement): FieldPlan | undefined {
  const button = trigger.closest(buttons + ', [class*="login-btn" i], [class*="login_btn" i]');
  if (!button || button.closest('a')) return;
  for (let region = button.parentElement; region && region !== owner && owner.contains(region); region = region.parentElement) {
    const forms = region.querySelectorAll('form');
    if (!forms.length) continue;
    const form = forms[0]!;
    const wrapper = form.parentElement;
    const wrapped = wrapper?.tagName === 'DIV' && wrapper.childElementCount === 1 && wrapper.parentElement === region
      && wrapper.nextElementSibling === button && loginContext(form) && /(?:^|[\s_-])login[-_]submit(?:[\s_-]|$)/i.test(button.className);
    if (forms.length !== 1 || (wrapper !== region && !wrapped) || form.matches(':invalid') || registrationHeading(region)
      || !(form.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING)
      || trigger.closest(loginRegion) !== form.closest(loginRegion) || submissionOwner(region) !== owner
      || form.querySelector(buttons + ', input[type="image"]') || hasLoginButton(form, form, false, true)
      || [...region.querySelectorAll('input')].some(field => field.form !== form && loginField(field))) return;
    return afterDismissal(reminderPlan(form));
  }
}

export function submittedLoginPlan(trigger: Element, gesture: SubmitGesture): FieldPlan | undefined {
  if (gesture === 'submit') return trigger instanceof HTMLFormElement ? reminderPlan(trigger) : undefined;
  const enter = gesture === 'enter';
  const owner = submissionOwner(trigger);
  if (owner instanceof HTMLFormElement) {
    if (owner.matches(':invalid') || registrationHeading(owner)) return;
    const control = trigger.closest('button, input');
    if (enter) {
      if (!(trigger instanceof HTMLInputElement && passwordControl(trigger)) || !hasLoginButton(owner, owner)) return;
    } else {
      if (!isLoginButton(trigger, owner)) return;
      if ((control instanceof HTMLButtonElement || control instanceof HTMLInputElement)
        && (control.type !== 'button' || control.form !== owner)) return;
    }
    const fields = Array.from(owner.elements).filter((el): el is HTMLInputElement => el instanceof HTMLInputElement && loginField(el));
    const password = fields.find(passwordControl);
    if (!password || (enter && trigger !== password)) return;
    const plan = planFields(password, 'login', fields, true, owner, !enter);
    return enter || !control || control.textContent?.trim() === '企业登录' ? afterDismissal(plan) : plan;
  }
  if (enter ? !(trigger instanceof HTMLInputElement && passwordControl(trigger)) : !isLoginButton(trigger, owner, true)) return undefined;
  const group = submittedGroup(trigger, owner);
  if (!group) return enter ? undefined : adjacentLoginForm(trigger, owner);
  if (registrationHeading(group.region)) return undefined;
  const section = group.region.closest(loginRegion);
  if (section && section !== group.region && registrationHeading(section)) return undefined;
  const accounts = group.fields.filter(field => fieldRole(field) === 'username');
  if (accounts.length !== 1 || hasSeparateAccountAction(accounts[0]!, group.password, owner)) return undefined;
  // A login button outside a complete panel must not submit that panel's credentials.
  if (enter ? group.password !== trigger : submittedGroup(group.password, owner)?.region !== group.region) return undefined;
  const plan = planFields(group.password, 'login', group.fields, true, group.region);
  return trigger.closest('a') || (trigger instanceof HTMLInputElement && trigger.type === 'button' && !trigger.value)
    ? afterDismissal(plan) : plan;
}

export function findLoginPlan(automatic = false, roots?: FillRoot[]): FieldPlan | undefined {
  if (!automatic) {
    const field = activeInput();
    const focused = field && planFor(field, 'login');
    if (focused) return focused;
  }
  const fields = (roots ?? fillRoots()).flatMap(root => [...root.querySelectorAll<HTMLInputElement>(
    'input[type="password" i], input[type="email" i], input[autocomplete~="email" i], input[autocomplete~="username" i], ' +
    'input[autocomplete~="current-password" i], form input[name="username" i], form input[id="username" i]')]);
  const byForm = new Map<Element, FieldPlan>();
  for (const field of fields) {
    const scope = automatic ? reminderScope(field) : null;
    let plan: FieldPlan | undefined;
    if (automatic && !field.form && !inSameOriginFrames()) {
      plan = planFor(field, 'login');
    } else if (automatic && !field.form && !passwordControl(field)) {
      plan = standaloneAccountStep(field);
    } else if (automatic && !field.form) {
      if (fieldRole(field) === 'otp' || !editable(field) || (scope && registrationHeading(scope))) continue;
      const owner = submissionOwner(field);
      const group = submittedGroup(field, owner, true);
      if (group) {
        if (group.password !== field || registrationHeading(group.region)) continue;
        plan = planFields(field, 'login', group.fields, true, group.region);
        if (!plan?.username || hasSeparateAccountAction(plan.username, field, owner)) continue;
      } else if (scope && hasLoginButton(scope)) {
        plan = reminderPlan(scope);
      }
    } else {
      plan = planFor(field, 'login', scope ?? undefined);
    }
    if (automatic && plan?.password && (plan.password !== field
      || !plan.username && !field.autocomplete.toLowerCase().split(/\s+/).includes('current-password'))) continue;
    if (plan) byForm.set(plan.password ?? plan.trigger, plan);
  }
  const plan = byForm.size === 1 ? byForm.values().next().value : undefined;
  if (automatic && plan && (plan.password?.value || (!plan.password && plan.username?.value)
    || plan.destinations.some(origin => origin !== location.origin))) return undefined;
  return plan;
}

export function samePlan(a: FieldPlan, b: FieldPlan): boolean {
  return a.trigger === b.trigger && a.username === b.username && a.password === b.password && a.confirmation === b.confirmation
    && a.waitForDismissal === b.waitForDismissal && a.destinations.join() === b.destinations.join();
}
