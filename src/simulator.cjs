const { ACTIONS } = require('./workflow.cjs');

// This adapter never connects to the real game or consumes real resources.
class Simulator {
  constructor(options = {}) {
    this.options = options; this.epoch = options.epoch || 'simulation';
    this.taskKey = options.taskKey || 'simulation-cycle';
    this.screen = options.screen || 'authenticated'; this.time = 0; this.seq = 0;
    this.stamina = options.stamina ?? 35; this.cost = options.cost || 10;
    this.battleId = 0; this.starts = 0; this.ledger = new Map(); this.pendingTransition = null;
    this.applied = []; this.blackoutRemaining = 0;
  }
  now() { return this.time; }
  async wait(ms) { this.time += ms; }
  schedule(screen, delay = this.options.delay ?? 2) { this.pendingTransition = { screen, left: delay }; }
  async observe() {
    if (this.pendingTransition && this.pendingTransition.left-- <= 0) {
      this.screen = this.pendingTransition.screen; this.pendingTransition = null;
      if (this.screen === 'battle') this.schedule('result', this.options.battleDelay ?? 3);
    }
    const labelMap = { guest: ['开始游戏'], authenticated: ['进入游戏'], title: ['点击进入'],
      agreement: ['接受'], notice: ['我知道了'], world: ['查看体力'],
      stamina_menu: ['开始挑战', '返回角色场景'], result: ['确认结算'], compatibility_error: ['立即切换'], disconnected: ['退出游戏'] };
    let screens = [{ name: this.screen, score: 1 }];
    if (this.options.omitDetector === this.screen) screens = [];
    if (this.options.flickerEvery && this.seq % this.options.flickerEvery === 0) screens = [];
    if (this.options.conflict) screens.push({ name: 'title', score: 1 });
    const observation = {
      id: `${this.epoch}:${++this.seq}`, seq: this.seq, epoch: this.epoch,
      signature: `${this.screen}:${this.stamina}:${this.battleId}`,
      screens, targets: (labelMap[this.screen] || []).map(label => ({ label })),
      facts: { stamina: this.stamina, battleId: this.battleId ? `battle-${this.battleId}` : null, spent: this.cost, accountId: this.options.accountId || 'sim-account' },
      screenshot: this.screen === 'title' ? this.options.titleImage : this.screen === 'world' ? this.options.worldImage : this.screen === 'compatibility_error' ? this.options.compatibilityImage : undefined,
      size: { width: 1440, height: 900 }, simulation: true,
    };
    this.latest = observation;
    if (this.options.observationHook) this.options.observationHook(observation, this);
    return observation;
  }
  async execute(command) {
    if (this.ledger.has(command.id)) return { status: 'duplicate' };
    if (command.epoch !== this.epoch || command.observationId !== this.latest?.id) return { status: 'stale' };
    const spec = ACTIONS[command.action];
    if (!spec || !spec.from.includes(this.screen)) return { status: 'invalid_precondition' };
    this.ledger.set(command.id, command.action);
    this.applied.push(command.action);
    switch (command.action) {
      case 'open_login': this.schedule('login'); break;
      case 'dismiss_notice': this.schedule('authenticated'); break;
      case 'enter_cloud': this.screen = 'loading'; this.schedule(this.options.agreement ? 'agreement' : 'title'); break;
      case 'accept_agreement': this.schedule('title'); break;
      case 'enter_world': this.screen = 'loading'; this.schedule('world'); break;
      case 'switch_compatibility': this.screen = 'loading'; this.schedule(this.options.repeatCompatibility ? 'compatibility_error' : 'authenticated'); break;
      case 'exit_disconnected': this.screen = 'loading'; this.schedule('authenticated'); break;
      case 'inspect_stamina': this.schedule('stamina_menu'); break;
      case 'start_battle':
        if (this.stamina < this.cost) throw new Error('SIM_OVERSPEND');
        this.starts++; this.stamina -= this.cost; this.battleId++;
        this.screen = 'loading'; this.schedule('battle'); break;
      case 'ack_result': this.schedule('world'); break;
      case 'return_world': this.schedule('world'); break;
      default: throw new Error('UNKNOWN_ACTION');
    }
    if (this.options.crashAfterAction === command.action) {
      this.options.crashAfterAction = null;
      throw new Error('SIMULATED_CRASH_AFTER_EFFECT');
    }
    return { status: 'applied' };
  }
}
module.exports = { Simulator };
