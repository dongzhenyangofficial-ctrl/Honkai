const { randomUUID } = require('node:crypto');
const { LOGIN_ACTIONS } = require('./login-states.cjs');

const ACTIONS = {
  open_login: { target: '开始游戏', from: ['guest'], expected: ['login', 'authenticated'] },
  request_sms: { target: '获取验证码', from: ['login'], expected: ['sms_wait', 'authenticated'] },
  submit_code: { target: '登录', from: ['sms_wait', 'code_rejected'], expected: ['authenticated', 'code_rejected'] },
  enter_cloud: { target: '进入游戏', from: ['authenticated'], expected: ['agreement', 'title', 'world'] },
  accept_agreement: { target: '接受', alternatives: ['同意'], from: ['agreement'], expected: ['title', 'world'] },
  enter_world: { target: '点击进入', alternatives: ['点击开始'], from: ['title'], expected: ['world'] },
  dismiss_notice: { target: '我知道了', from: ['notice'], expected: ['authenticated', 'title', 'world'] },
  switch_compatibility: { target: '立即切换', from: ['compatibility_error'], expected: ['authenticated', 'title', 'world'] },
  exit_disconnected: { target: '退出游戏', from: ['disconnected'], expected: ['authenticated', 'guest', 'login'] },
  inspect_stamina: { target: '查看体力', from: ['world'], expected: ['stamina_menu'], simulationOnly: true },
  start_battle: { target: '开始挑战', from: ['stamina_menu'], expected: ['battle', 'result'], simulationOnly: true },
  ack_result: { target: '确认结算', from: ['result'], expected: ['world', 'stamina_menu'], simulationOnly: true },
  return_world: { target: '返回角色场景', from: ['stamina_menu'], expected: ['world'], simulationOnly: true },
};
const CLOUD_TRANSITION_ACTIONS = new Set([
  'enter_cloud', 'accept_agreement', 'enter_world', 'dismiss_notice', 'switch_compatibility', 'exit_disconnected',
]);

function newContext(goal = 'enter_scene', options = {}) {
  if (!['enter_scene', 'drain_stamina'].includes(goal)) throw new Error('UNKNOWN_GOAL');
  if (options.cost !== undefined && (!Number.isInteger(options.cost) || options.cost <= 0)) throw new Error('INVALID_COST');
  return {
    version: 1, runId: randomUUID(), goal, scope: options.scope || 'simulation',
    phase: 'ensure_scene', status: 'running', revision: 0, pending: null,
    completedBattleIds: [], activeBattleId: null, stamina: null, initialStamina: null,
    cost: options.cost || 10, consumed: 0, actions: 0, agentCalls: 0,
    recent: [], lastSeq: -1, epoch: options.epoch || 'simulation',
    taskKey: options.taskKey || (options.scope === 'live' ? 'enter-scene' : 'simulation-cycle'), accountId: options.accountId || null,
    auth: { smsRequested: false, codeAttempts: 0 },
    compatibilitySwitches: 0,
    reconnects: 0,
  };
}

function recognize(observation) {
  const candidates = observation.screens.filter(s => s.score >= 0.8).sort((a, b) => b.score - a.score);
  if (!candidates.length) return { screen: 'unknown', conflict: false };
  if (candidates[1] && candidates[0].name !== candidates[1].name && candidates[0].score - candidates[1].score < 0.15)
    return { screen: 'unknown', conflict: true };
  return { screen: candidates[0].name, conflict: false };
}

function enabledActions(ctx, observation, screen) {
  const labels = (observation.targets || []).map(t => t.label);
  return Object.entries(ACTIONS).filter(([id, spec]) => {
    if (spec.simulationOnly && ctx.scope !== 'simulation') return false;
    if (ctx.pending) return false; // Uncertain effects must be reconciled, never repeated.
    if (id === 'request_sms' && (!observation.facts?.phoneAvailable || ctx.auth?.smsRequested || observation.facts?.smsSent)) return false;
    if (id === 'submit_code' && !observation.facts?.codeAvailable) return false;
    if (id === 'switch_compatibility' && ctx.compatibilitySwitches >= 1) return false;
    if (id === 'exit_disconnected' && ctx.reconnects >= 1) return false;
    if (id === 'inspect_stamina' && ctx.phase !== 'inspect') return false;
    if (id === 'start_battle' && (ctx.phase !== 'grind' || !(ctx.stamina >= ctx.cost))) return false;
    if (id === 'ack_result' && ctx.phase !== 'settle') return false;
    if (id === 'return_world' && ctx.phase !== 'finish') return false;
    if (!spec.simulationOnly && !['ensure_scene', 'inspect', 'grind', 'settle', 'finish'].includes(ctx.phase)) return false;
    const observedTarget = [spec.target, ...(spec.alternatives || [])].some(t => labels.includes(t));
    return spec.from.includes(screen) || (screen === 'unknown' && observedTarget);
  }).map(([id]) => id);
}

function rule(ctx, screen) {
  const common = LOGIN_ACTIONS;
  if (common[screen]) return common[screen];
  if (ctx.goal === 'drain_stamina') {
    if (ctx.phase === 'inspect' && screen === 'world') return 'inspect_stamina';
    if (ctx.phase === 'grind' && screen === 'stamina_menu') return 'start_battle';
    if (ctx.phase === 'settle' && screen === 'result') return 'ack_result';
    if (ctx.phase === 'finish' && screen === 'stamina_menu') return 'return_world';
  }
  return null;
}

function reconcile(ctx, observation, screen, stableWorld) {
  const facts = observation.facts || {};
  ctx.auth ||= { smsRequested: false, codeAttempts: 0 };
  if (facts.smsSent) ctx.auth.smsRequested = true;
  if (ctx.pending && ACTIONS[ctx.pending.action].expected.includes(screen)) {
    ctx.recent.push({ type: 'verified', action: ctx.pending.action, id: ctx.pending.id, screen });
    if (ctx.pending.action === 'start_battle') ctx.activeBattleId = facts.battleId || ctx.activeBattleId;
    ctx.pending = null;
  } else if (ctx.pending && CLOUD_TRANSITION_ACTIONS.has(ctx.pending.action) &&
    ['compatibility_error', 'disconnected'].includes(screen)) {
    ctx.recent.push({ type: 'transition_failed', action: ctx.pending.action, id: ctx.pending.id,
      screen, observationId: observation.id, reason: 'recognized_cloud_failure' });
    ctx.pending = null;
  }
  if (ctx.phase === 'ensure_scene' && screen === 'world' && stableWorld) {
    ctx.phase = ctx.goal === 'enter_scene' ? 'done' : 'inspect';
  }
  if (ctx.goal === 'drain_stamina') {
    if (screen === 'stamina_menu' && ['inspect', 'grind'].includes(ctx.phase)) {
      if (!Number.isInteger(facts.stamina) || facts.stamina < 0) throw new Error('INVALID_STAMINA_EVIDENCE');
      if (ctx.stamina !== null && facts.stamina !== ctx.stamina) throw new Error('UNEXPLAINED_STAMINA_CHANGE');
      ctx.stamina = facts.stamina;
      if (ctx.initialStamina === null) ctx.initialStamina = facts.stamina;
      ctx.phase = facts.stamina >= ctx.cost ? 'grind' : 'finish';
    }
    if (screen === 'result' && ctx.phase === 'grind') {
      if (!facts.battleId || facts.battleId !== ctx.activeBattleId) throw new Error('UNMATCHED_BATTLE_RESULT');
      if (!ctx.completedBattleIds.includes(facts.battleId)) {
        if (facts.spent !== ctx.cost || facts.stamina !== ctx.stamina - ctx.cost) throw new Error('RESULT_ACCOUNTING_CONFLICT');
        ctx.completedBattleIds.push(facts.battleId);
        ctx.stamina = facts.stamina;
        ctx.consumed += facts.spent;
      }
      ctx.phase = 'settle';
    }
    if (ctx.phase === 'settle' && !ctx.pending && ['world', 'stamina_menu'].includes(screen)) {
      ctx.activeBattleId = null;
      ctx.phase = 'inspect';
    }
    if (ctx.phase === 'finish' && screen === 'world' && stableWorld) ctx.phase = 'done';
  }
  if (ctx.phase === 'done') ctx.status = 'completed';
  ctx.recent = ctx.recent.slice(-12);
}

class Workflow {
  constructor({ adapter, context, agent, save = async () => {}, event = async () => {}, config = {} }) {
    require('./adapter-upgrade.cjs')(adapter);
    this.adapter = adapter; this.ctx = context; this.agent = agent; this.save = save; this.event = event;
    this.config = { pollMs: 5000, unknownMs: 15000, pendingMs: 90000, loadingMs: 180000, totalMs: 600000,
      maxAgentCalls: 2, maxSteps: 1000, inputMs: 600000, disabledRules: [], ...config };
    for (const field of ['pollMs', 'unknownMs', 'pendingMs', 'loadingMs', 'totalMs', 'inputMs'])
      if (!Number.isFinite(this.config[field]) || this.config[field] <= 0) throw new Error('INVALID_CONFIG:' + field);
    if (!Number.isInteger(this.config.maxAgentCalls) || this.config.maxAgentCalls < 0) throw new Error('INVALID_AGENT_BUDGET');
    this.stableWorld = 0; this.unknownSince = null; this.loadingSince = null;
  }
  async persist(type, details = {}) {
    this.ctx.revision++;
    await this.save(structuredClone(this.ctx));
    await this.event({ type, revision: this.ctx.revision, phase: this.ctx.phase, ...details });
  }
  async issue(action, observation, screen, source) {
    if (!enabledActions(this.ctx, observation, screen).includes(action)) throw new Error('ACTION_NOT_ALLOWED:' + action);
    const id = `${this.ctx.runId}:${this.ctx.actions + 1}`;
    this.ctx.actions++;
    if (action === 'submit_code') this.ctx.auth.codeAttempts++;
    if (action === 'switch_compatibility') this.ctx.compatibilitySwitches = (this.ctx.compatibilitySwitches || 0) + 1;
    if (action === 'exit_disconnected') this.ctx.reconnects = (this.ctx.reconnects || 0) + 1;
    this.ctx.pending = { id, action, preparedAt: this.adapter.now(), source, observationId: observation.id };
    await this.persist('action_prepared', { id, action, source });
    // A receipt is not completion. Only later observation commits a transition.
    const receipt = await this.adapter.execute({ id, action, observationId: observation.id, epoch: observation.epoch });
    if (receipt.status === 'stale' || receipt.reason === 'DOM_ACTION_TIMEOUT_REOBSERVE') {
      this.ctx.pending = null;
      await this.persist('stale_action_discarded', { id });
      return;
    }
    if (!['applied', 'duplicate'].includes(receipt.status)) throw new Error('EXECUTOR_REJECTED:' + receipt.status);
    this.ctx.pending.receipt = receipt.status;
    if (action === 'request_sms') this.ctx.auth.smsRequested = true;
    this.ctx.recent.push({ type: 'issued', id, action, source });
    await this.persist('action_issued', { id, action, source });
  }
  async consult(observation, screen, reason) {
    if (!this.agent || this.ctx.agentCalls >= this.config.maxAgentCalls) throw new Error('AGENT_REQUIRED:' + reason);
    // Credentials are supplied through the explicit input channel, never inferred by recovery.
    const allowed = enabledActions(this.ctx, observation, screen).filter(id => !['request_sms', 'submit_code'].includes(id));
    this.ctx.agentCalls++;
    await this.persist('agent_requested', { reason, observationId: observation.id });
    const decision = await this.agent.decide({ observation: structuredClone(observation), context: structuredClone(this.ctx), allowedActions: allowed,
      contracts: Object.fromEntries(allowed.map(id => [id, ACTIONS[id]])), reason });
    await this.event({ type: 'agent_returned', decision });
    if (decision.observationId !== observation.id) throw new Error('STALE_AGENT_RESPONSE');
    if (['wait', 'stop'].includes(decision.action) && decision.expected !== 'none') throw new Error('INVALID_AGENT_CONTRACT');
    if (decision.action === 'stop') throw new Error('AGENT_STOP:' + decision.reason);
    if (decision.action === 'wait') { this.unknownSince = this.adapter.now(); return; }
    if (!allowed.includes(decision.action) || !ACTIONS[decision.action].expected.includes(decision.expected))
      throw new Error('INVALID_AGENT_CONTRACT');
    // The world may have changed while the model was thinking. Observe before acting.
    const fresh = await this.adapter.observe();
    if (fresh.epoch !== observation.epoch || fresh.signature !== observation.signature) {
      await this.event({ type: 'agent_action_discarded', reason: 'observation changed' });
      this.unknownSince = null; return;
    }
    await this.issue(decision.action, fresh, recognize(fresh).screen, 'agent');
    this.unknownSince = null;
  }
  async run() {
    const started = this.adapter.now();
    let inputStarted = null, inputTime = 0;
    this.ctx.status = 'running';
    delete this.ctx.error;
    // Completion is revalidated in a new browser/session, never trusted from disk alone.
    if (this.ctx.phase === 'done' && this.ctx.goal === 'enter_scene') this.ctx.phase = 'ensure_scene';
    try {
      for (let step = 0; step < this.config.maxSteps; step++) {
        if (inputStarted === null && this.adapter.now() - started - inputTime > this.config.totalMs) throw new Error('WORKFLOW_DEADLINE');
        const obs = await this.adapter.observe();
        if (obs.epoch !== this.ctx.epoch) throw new Error('SESSION_EPOCH_CHANGED');
        if (this.adapter.taskKey && this.adapter.taskKey !== this.ctx.taskKey) throw new Error('TASK_SCOPE_CHANGED');
        if (obs.seq <= this.ctx.lastSeq) { await this.event({ type: 'stale_observation_ignored' }); await this.adapter.wait(this.config.pollMs); continue; }
        if (obs.facts?.accountId) {
          if (this.ctx.accountId && this.ctx.accountId !== obs.facts.accountId) throw new Error('ACCOUNT_CHANGED');
          this.ctx.accountId = obs.facts.accountId;
        }
        this.ctx.lastSeq = obs.seq;
        const { screen, conflict } = recognize(obs);
        this.stableWorld = screen === 'world' ? this.stableWorld + 1 : 0;
        reconcile(this.ctx, obs, screen, this.stableWorld >= 2);
        await this.persist('observed', { screen, observationId: obs.id, conflict });
        if (this.ctx.status === 'completed') return this.ctx;
        if (this.config.requireSession && ['login', 'sms_wait', 'code_rejected'].includes(screen)) {
          this.ctx.status = 'needs_input'; this.ctx.inputReason = 'session_required';
          await this.persist('input_required', { reason: this.ctx.inputReason }); return this.ctx;
        }
        const needsPhone = screen === 'login' && !obs.facts?.phoneAvailable && !this.ctx.pending;
        const needsCode = ['sms_wait', 'code_rejected'].includes(screen) && !obs.facts?.codeAvailable && !this.ctx.pending;
        if (needsPhone || needsCode) {
          this.ctx.status = 'needs_input';
          this.ctx.inputReason = needsPhone ? 'phone_required' : screen === 'code_rejected' ? 'code_rejected' : 'verification_code';
          await this.persist('input_required', { reason: this.ctx.inputReason });
          if (!this.adapter.supportsInput) return this.ctx;
          inputStarted ??= this.adapter.now();
          if (this.adapter.now() - inputStarted > this.config.inputMs) throw new Error('INPUT_TIMEOUT');
          await this.adapter.wait(this.config.pollMs); continue;
        }
        if (inputStarted !== null) { inputTime += this.adapter.now() - inputStarted; inputStarted = null; }
        this.ctx.status = 'running'; delete this.ctx.inputReason;
        if (this.ctx.pending) {
          const knownWait = ['loading', 'queue', 'battle'].includes(screen);
          const age = this.adapter.now() - this.ctx.pending.preparedAt;
          if (knownWait && age > this.config.loadingMs) throw new Error('KNOWN_WAIT_TIMEOUT:' + screen);
          if (!knownWait && age > this.config.pendingMs) await this.consult(obs, screen, 'unverified_action');
          await this.adapter.wait(this.config.pollMs); continue;
        }
        if (['loading', 'queue', 'battle'].includes(screen)) {
          this.unknownSince = null;
          this.loadingSince ??= this.adapter.now();
          if (this.adapter.now() - this.loadingSince > this.config.loadingMs) throw new Error('KNOWN_WAIT_TIMEOUT:' + screen);
          await this.adapter.wait(this.config.pollMs); continue;
        }
        this.loadingSince = null;
        const chosen = rule(this.ctx, screen === 'code_rejected' ? 'sms_wait' : screen);
        if (chosen && !this.config.disabledRules.includes(chosen)) {
          await this.issue(chosen, obs, screen, 'rule'); this.unknownSince = null;
        } else if (screen === 'world' && this.ctx.phase === 'ensure_scene') {
          // Stabilize the completion evidence; no agent needed for the first frame.
          this.unknownSince = null;
        } else {
          this.unknownSince ??= this.adapter.now();
          if (this.adapter.now() - this.unknownSince >= this.config.unknownMs)
            await this.consult(obs, screen, conflict ? 'recognition_conflict' : 'no_applicable_rule');
        }
        await this.adapter.wait(this.config.pollMs);
      }
      throw new Error('STEP_BUDGET_EXCEEDED');
    } catch (error) {
      this.ctx.status = 'blocked'; this.ctx.error = error.message;
      await this.persist('blocked', { error: error.message });
      return this.ctx;
    }
  }
}

module.exports = { Workflow, newContext, recognize, enabledActions, ACTIONS, reconcile, rule };
