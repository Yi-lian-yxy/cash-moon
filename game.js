/* =========================================================
   现金流游戏 · 逻辑层 v2
   流程：掷骰移动 → 经过发薪日按月结算 → 落格触发事件
   目标：被动收入 > 生活开支 + 贷款月供（财务自由）
   ========================================================= */
(function () {
  'use strict';

  var ICONS = {
    payday: '💵', small: '🏪', big: '🏢', market: '📊',
    expense: '💸', chance: '🎯', charity: '❤️', tax: '🧾'
  };
  var TYPE_NAMES = {
    payday: '发薪日', small: '小生意', big: '大生意', market: '市场风云',
    expense: '额外支出', chance: '机会', charity: '慈善', tax: '税务申报'
  };
  var LOAN_NAMES = { mortgage: '抵押贷款', credit: '信用贷款', card: '信用卡欠款' };

  var state = null;
  var busy = false;
  var lastDrawn = {};
  var seq = 1;
  var activeTab = 'bank';
  var toastTimer = null;

  var els = {
    board: document.getElementById('board'),
    dice: document.getElementById('dice'),
    rollBtn: document.getElementById('rollBtn'),
    log: document.getElementById('log'),
    overlay: document.getElementById('overlay'),
    dialog: document.getElementById('dialog'),
    toast: document.getElementById('toast'),
    tabs: document.getElementById('tabs'),
    panel: document.getElementById('panel'),
    professionLabel: document.getElementById('professionLabel'),
    monthLabel: document.getElementById('monthLabel'),
    rollLabel: document.getElementById('rollLabel'),
    knowledgeBtn: document.getElementById('knowledgeBtn'),
    knowledgeCount: document.getElementById('knowledgeCount'),
    rulesBtn: document.getElementById('rulesBtn'),
    restartBtn: document.getElementById('restartBtn'),
    netSalaryVal: document.getElementById('netSalaryVal'),
    passiveVal: document.getElementById('passiveVal'),
    livingVal: document.getElementById('livingVal'),
    debtPayVal: document.getElementById('debtPayVal'),
    cashflowVal: document.getElementById('cashflowVal'),
    cashVal: document.getElementById('cashVal'),
    debtVal: document.getElementById('debtVal'),
    freedomPct: document.getElementById('freedomPct'),
    freedomBar: document.getElementById('freedomBar'),
    netWorthVal: document.getElementById('netWorthVal'),
    savingsVal: document.getElementById('savingsVal'),
    creditVal: document.getElementById('creditVal'),
    lifestyleVal: document.getElementById('lifestyleVal')
  };

  /* ================= 工具 ================= */
  function fmt(n) {
    var v = Math.round(n);
    return (v < 0 ? '-$' : '$') + Math.abs(v).toLocaleString('en-US');
  }
  function pct(r) { return (r * 100).toFixed(1) + '%'; }
  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function roundUp(v, step) { return Math.ceil(v / step) * step; }
  function sleep(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }
  function drawCard(deck) {
    var pool = deck.length > 1
      ? deck.filter(function (c) { return c.id !== lastDrawn[deck]; })
      : deck;
    var card = pool[Math.floor(Math.random() * pool.length)];
    lastDrawn[deck] = card.id;
    return card;
  }
  function learn(lesson, from) {
    if (!lesson || !state) return;
    var exists = state.knowledge.some(function (k) { return k.title === lesson.title; });
    if (!exists) state.knowledge.push({ title: lesson.title, body: lesson.body, from: from });
  }
  function addLog(type, text) {
    state.logs.unshift({ type: type, text: text });
    if (state.logs.length > 5) state.logs.pop();
  }
  function toast(text) {
    els.toast.textContent = text;
    els.toast.classList.add('show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { els.toast.classList.remove('show'); }, 1800);
  }

  /* ================= 财务计算 ================= */
  function lifestyleObj() {
    for (var i = 0; i < LIFESTYLE.length; i++) {
      if (LIFESTYLE[i].id === state.lifestyle) return LIFESTYLE[i];
    }
    return LIFESTYLE[1];
  }

  function salaryTax() {
    var tax = 0, prev = 0;
    CONFIG.taxBrackets.forEach(function (b) {
      if (state.salary <= prev) return;
      var part = Math.min(state.salary, b.upTo) - prev;
      tax += part * (b.rate + state.taxExtra);
      prev = b.upTo;
    });
    return Math.round(tax);
  }
  function netSalary() { return state.salary - salaryTax(); }

  function assetGross() {
    var s = 0;
    state.assets.forEach(function (a) {
      s += a.income * a.scale * state.market.income[a.cat];
    });
    return Math.round(s);
  }
  function assetUpkeep() {
    var s = 0;
    state.assets.forEach(function (a) {
      s += a.upkeep * a.scale * state.market.upkeep;
    });
    return Math.round(s);
  }
  function passiveNet() { return assetGross() - assetUpkeep() + state.sideIncome; }
  function savingsInterest() { return Math.round(state.savings * CONFIG.savingsRate); }
  function livingCost() {
    return Math.round((state.livingBase + state.livingExtra) * lifestyleObj().mult);
  }

  function loanRate(loan) {
    var base = loan.type === 'mortgage' ? CONFIG.mortgageRate
      : (loan.type === 'card' ? CONFIG.cardRate : CONFIG.creditRate);
    var mult = loan.type === 'mortgage'
      ? 1
      : 1 + (CONFIG.creditBase - state.creditScore) / CONFIG.creditBase * 0.8;
    return Math.max(0.001, base * mult + state.rateAdj);
  }
  function loanParts(loan) {
    var interest = Math.round(loan.principal * loanRate(loan));
    var principal = Math.round(Math.min(
      loan.principal,
      Math.max(CONFIG.minPrincipal, loan.principal * CONFIG.amortize)
    ));
    return { interest: interest, principal: principal, total: interest + principal };
  }
  function debtParts() {
    var i = 0, p = 0;
    state.loans.forEach(function (l) {
      var x = loanParts(l);
      i += x.interest;
      p += x.principal;
    });
    return { interest: i, principal: p, total: i + p };
  }
  function debtPayment() { return debtParts().total; }

  function totalIncome() { return netSalary() + passiveNet() + savingsInterest(); }
  function totalExpense() { return livingCost() + debtPayment(); }
  function monthlyCashflow() { return totalIncome() - totalExpense(); }

  function totalDebt() {
    var s = 0;
    state.loans.forEach(function (l) { s += l.principal; });
    return Math.round(s);
  }
  function mortgageUsed() {
    var s = 0;
    state.loans.forEach(function (l) { if (l.type === 'mortgage') s += l.principal; });
    return Math.round(s);
  }
  function creditUsed() {
    var s = 0;
    state.loans.forEach(function (l) { if (l.type !== 'mortgage') s += l.principal; });
    return Math.round(s);
  }
  function creditLimit() {
    return Math.round(state.profession.creditLimit *
      clamp(state.creditScore / CONFIG.creditBase, 0.5, 1.3));
  }
  function mortgageLimit() {
    return Math.round(netSalary() * 12 * CONFIG.mortgageYears *
      clamp(state.creditScore / CONFIG.creditBase, 0.6, 1.2));
  }
  function creditCapacity() { return Math.max(0, creditLimit() - creditUsed()); }
  function mortgageCapacity() { return Math.max(0, mortgageLimit() - mortgageUsed()); }

  function assetValue(a) {
    return Math.round(a.price * a.scale * state.market.value[a.cat]);
  }
  function assetNet(a) {
    return Math.round(
      a.income * a.scale * state.market.income[a.cat] -
      a.upkeep * a.scale * state.market.upkeep
    );
  }
  function assetsValue() {
    var s = 0;
    state.assets.forEach(function (a) { s += assetValue(a); });
    return Math.round(s);
  }
  function netWorth() { return state.cash + state.savings + assetsValue() - totalDebt(); }
  function isFree() { return passiveNet() > totalExpense(); }
  function freedomPct() {
    var e = totalExpense();
    return e > 0 ? Math.round(passiveNet() / e * 100) : 100;
  }

  function findAsset(id) {
    for (var i = 0; i < state.assets.length; i++) {
      if (state.assets[i].id === id) return state.assets[i];
    }
    return null;
  }
  function findLoan(id) {
    for (var i = 0; i < state.loans.length; i++) {
      if (state.loans[i].id === id) return state.loans[i];
    }
    return null;
  }
  function assetLoan(a) {
    var s = 0;
    state.loans.forEach(function (l) { if (l.assetId === a.id) s += l.principal; });
    return Math.round(s);
  }
  function makeAsset(card, basis, scale) {
    return {
      id: seq++,
      cardId: card.id,
      name: card.name,
      icon: card.icon,
      cat: card.cat,
      price: card.price,
      income: card.income,
      upkeep: card.upkeep,
      scale: scale || 1,
      costBasis: basis,
      loanId: null
    };
  }
  function saleCalc(a) {
    var gross = assetValue(a);
    var fee = Math.round(gross * CONFIG.sellFee);
    var gain = Math.max(0, gross - fee - a.costBasis);
    var tax = Math.round(gain * CONFIG.capitalGainsTax);
    var payoff = assetLoan(a);
    return { gross: gross, fee: fee, tax: tax, payoff: payoff, net: gross - fee - tax - payoff };
  }

  /* ================= 渲染 ================= */
  /* 8 列 × 6 行环形：上边 8 格 → 右边 4 格 → 下边 8 格 → 左边 4 格 */
  function cellPosition(i) {
    if (i < 8) return { col: i + 1, row: 1 };
    if (i < 12) return { col: 8, row: i - 6 };
    if (i < 20) return { col: 20 - i, row: 6 };
    return { col: 1, row: 25 - i };
  }

  function renderBoard() {
    var old = els.board.querySelectorAll('.cell');
    old.forEach(function (n) { n.remove(); });

    BOARD.forEach(function (cell, i) {
      var el = document.createElement('div');
      var pos = cellPosition(i);
      el.className = 'cell t-' + cell.type + (i === state.pos ? ' current' : '');
      el.style.gridColumn = String(pos.col);
      el.style.gridRow = String(pos.row);
      el.innerHTML = '<span class="idx">' + (i + 1) + '</span>' +
        '<span class="icon">' + ICONS[cell.type] + '</span>' +
        '<span class="full">' + cell.label + '</span>' +
        '<span class="short">' + cell.short + '</span>';
      els.board.appendChild(el);
    });
  }

  function renderStatement() {
    var flow = monthlyCashflow();
    els.netSalaryVal.textContent = fmt(netSalary());
    els.passiveVal.textContent = fmt(passiveNet());
    els.livingVal.textContent = fmt(livingCost());
    els.debtPayVal.textContent = fmt(debtPayment());
    els.cashflowVal.textContent = fmt(flow);
    els.cashflowVal.className = flow >= 0 ? 'pos' : 'neg';
    els.cashVal.textContent = fmt(state.cash);
    els.cashVal.className = state.cash >= 0 ? 'pos' : 'neg';
    els.debtVal.textContent = fmt(totalDebt());
    els.debtVal.className = totalDebt() > 0 ? 'neg' : '';

    var p = freedomPct();
    els.freedomPct.textContent = p + '%';
    els.freedomBar.style.width = clamp(p, 0, 100) + '%';
    els.netWorthVal.textContent = fmt(netWorth());
    els.netWorthVal.className = netWorth() >= 0 ? 'pos' : 'neg';
    els.savingsVal.textContent = fmt(state.savings);
    els.creditVal.textContent = String(state.creditScore);
    els.lifestyleVal.textContent = lifestyleObj().icon + ' ' + lifestyleObj().name;
  }

  function renderHeader() {
    els.professionLabel.textContent = state.profession.icon + ' ' + state.profession.name;
    els.monthLabel.textContent = String(state.month);
    els.rollLabel.textContent = String(state.rolls);
    els.knowledgeCount.textContent = String(state.knowledge.length);
  }

  function renderLog() {
    els.log.innerHTML = state.logs.map(function (l) {
      return '<div class="log-item ' + l.type + '"><span class="tag">·</span><span>' + l.text + '</span></div>';
    }).join('');
  }

  /* ---------- 决策面板 ---------- */
  function miniBtn(act, arg, label, enabled) {
    return '<button class="mini-btn" data-act="' + act + '" data-arg="' + arg + '" type="button"' +
      (enabled && !busy ? '' : ' disabled') + '>' + label + '</button>';
  }
  function group(title, body) {
    return '<div class="group"><div class="group-title">' + title + '</div>' +
      '<div class="group-body">' + body + '</div></div>';
  }

  function bankHtml() {
    var cap = creditCapacity();
    var loans = state.loans.map(function (l) {
      var p = loanParts(l);
      var canStep = Math.min(CONFIG.repayStep, l.principal) <= state.cash;
      var canAll = state.cash >= l.principal;
      return '<div class="item">' +
        '<div class="item-main"><div class="item-name">' + (l.label || LOAN_NAMES[l.type]) + '</div>' +
        '<div class="item-sub">余额 ' + fmt(l.principal) + ' · 月利率 ' + pct(loanRate(l)) +
        ' · 月供 ' + fmt(p.total) + '（利息 ' + fmt(p.interest) + ' + 还本 ' + fmt(p.principal) + '）</div></div>' +
        '<div class="item-actions">' +
        miniBtn('repay', l.id + ':' + CONFIG.repayStep, '还 $1,000', canStep) +
        miniBtn('repay', l.id + ':all', '还清', canAll) +
        '</div></div>';
    }).join('');

    return '<div class="kv-grid">' +
      '<div class="kv"><span>信用分</span><b>' + state.creditScore + '</b></div>' +
      '<div class="kv"><span>信用额度</span><b>' + fmt(creditUsed()) + ' / ' + fmt(creditLimit()) + '</b></div>' +
      '<div class="kv"><span>抵押额度</span><b>' + fmt(mortgageUsed()) + ' / ' + fmt(mortgageLimit()) + '</b></div>' +
      '<div class="kv"><span>现金 / 储蓄</span><b>' + fmt(state.cash) + ' / ' + fmt(state.savings) + '</b></div>' +
      '</div>' +
      group('信用贷款 · 月利率 ' + pct(loanRate({ type: 'credit' })) + ' · 可借 ' + fmt(cap) +
        '（借来的钱要付利息，别用来消费）',
        miniBtn('borrow', '1000', '借 $1,000', cap >= 1000) +
        miniBtn('borrow', '5000', '借 $5,000', cap >= 5000) +
        miniBtn('borrow', 'max', '借满', cap >= 100)) +
      group('储蓄账户 · 月息 ' + pct(CONFIG.savingsRate) + ' · 余额 ' + fmt(state.savings) +
        '（流动性保险，不增值）',
        miniBtn('deposit', '1000', '存 $1,000', state.cash >= 1000) +
        miniBtn('deposit', '5000', '存 $5,000', state.cash >= 5000) +
        miniBtn('deposit', 'all', '全存', state.cash > 0) +
        miniBtn('withdraw', '1000', '取 $1,000', state.savings >= 1000) +
        miniBtn('withdraw', 'all', '全取', state.savings > 0)) +
      group('我的贷款 · 月供合计 ' + fmt(debtPayment()),
        loans || '<div class="empty">没有负债。额度不用白不用，但借了就要还。</div>');
  }

  function assetsHtml() {
    var canResearch = state.cash >= RESEARCH.cost &&
      (state.month - state.lastResearch) >= RESEARCH.cooldown;
    var waitMonths = Math.max(0, RESEARCH.cooldown - (state.month - state.lastResearch));
    var research = group('主动找项目 · 调研费 ' + fmt(RESEARCH.cost) +
      (canResearch ? ' · 现在可用' : (state.cash < RESEARCH.cost ? ' · 现金不足' : ' · 还需 ' + waitMonths + ' 个月')),
      miniBtn('research', 'small', '找小生意', canResearch) +
      miniBtn('research', 'big', '找大生意', canResearch) +
      '<div class="hint">' + RESEARCH.desc + '</div>');

    if (!state.assets.length) {
      return research + '<div class="empty">还没有资产。落到「小生意」或「大生意」格时买入，或先做一次市场调研。</div>';
    }
    var rows = state.assets.map(function (a) {
      var cat = ASSET_CATEGORIES[a.cat];
      var loan = assetLoan(a);
      var net = assetNet(a);
      var expandCost = Math.round(a.price * a.scale * CONFIG.expandRatio * state.discount);
      var sc = saleCalc(a);
      return '<div class="item">' +
        '<div class="item-main">' +
        '<div class="item-name">' + a.icon + ' ' + a.name +
        (a.scale > 1 ? ' <span class="pill">规模 ×' + a.scale.toFixed(1) + '</span>' : '') +
        ' <span class="pill cat-' + a.cat + '">' + cat.icon + ' ' + cat.name + '</span></div>' +
        '<div class="item-sub">市值 ' + fmt(assetValue(a)) + ' · 买入成本 ' + fmt(a.costBasis) +
        (loan ? ' · 抵押贷款 ' + fmt(loan) : '') + '</div>' +
        '<div class="item-sub">毛收入 ' + fmt(a.income * a.scale * state.market.income[a.cat]) +
        ' · 维护税费 ' + fmt(a.upkeep * a.scale * state.market.upkeep) +
        ' · 净现金流 <b class="' + (net >= 0 ? 'pos' : 'neg') + '">' + fmt(net) + '/月</b></div>' +
        '</div>' +
        '<div class="item-actions">' +
        miniBtn('expand', String(a.id), '扩张 ' + fmt(expandCost), state.cash >= expandCost) +
        miniBtn('sell', String(a.id), '卖出 → ' + fmt(sc.net), true) +
        '</div></div>';
    }).join('');
    return research + '<div class="asset-sum">持有 ' + state.assets.length + ' 项 · 总市值 ' + fmt(assetsValue()) +
      ' · 月净现金流 ' + fmt(passiveNet()) + '</div>' + rows;
  }

  function chartHtml() {
    var h = state.history;
    if (h.length < 2) {
      return '<div class="empty">再过几个月，这里会画出你的净资产曲线</div>';
    }
    var W = 300, H = 74, pad = 6;
    var nw = h.map(function (x) { return x.nw; });
    var ps = h.map(function (x) { return x.passive; });
    var all = nw.concat(ps, [0]);
    var min = Math.min.apply(null, all);
    var max = Math.max.apply(null, all);
    if (max === min) max = min + 1;
    function pts(arr) {
      return arr.map(function (v, i) {
        var x = pad + (W - pad * 2) * (i / (arr.length - 1));
        var y = H - pad - (H - pad * 2) * ((v - min) / (max - min));
        return x.toFixed(1) + ',' + y.toFixed(1);
      }).join(' ');
    }
    return '<svg class="chart" viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none">' +
      '<polyline points="' + pts(nw) + '" fill="none" stroke="#2f9e6b" stroke-width="2" />' +
      '<polyline points="' + pts(ps) + '" fill="none" stroke="#3b7fd6" stroke-width="2" stroke-dasharray="4 3" />' +
      '</svg>' +
      '<div class="legend"><span class="lg nw">净资产 ' + fmt(nw[nw.length - 1]) + '</span>' +
      '<span class="lg ps">被动收入 ' + fmt(ps[ps.length - 1]) + '</span></div>';
  }

  function reportHtml() {
    var dp = debtParts();
    var ls = lifestyleObj();
    var lsBtns = LIFESTYLE.map(function (l) {
      return '<button class="mini-btn' + (l.id === state.lifestyle ? ' on' : '') +
        '" data-act="lifestyle" data-arg="' + l.id + '" type="button"' +
        (busy ? ' disabled' : '') + '>' + l.icon + ' ' + l.name + '</button>';
    }).join('');

    var rows = [
      ['应发工资', fmt(state.salary), ''],
      ['工资税（预扣）', '-' + fmt(salaryTax()), 'neg'],
      ['税后工资', fmt(netSalary()), 'pos'],
      ['资产毛收入', fmt(assetGross()), ''],
      ['资产维护与税费', '-' + fmt(assetUpkeep()), 'neg'],
      ['副业等其他被动收入', fmt(state.sideIncome), ''],
      ['储蓄利息', fmt(savingsInterest()), ''],
      ['—', '—', ''],
      ['生活开支（' + ls.name + '）', '-' + fmt(livingCost()), 'neg'],
      ['贷款利息', '-' + fmt(dp.interest), 'neg'],
      ['贷款还本', '-' + fmt(dp.principal), 'neg'],
      ['—', '—', ''],
      ['月现金流', fmt(monthlyCashflow()), monthlyCashflow() >= 0 ? 'pos' : 'neg'],
      ['被动收入 ÷ 总支出', fmt(passiveNet()) + ' ÷ ' + fmt(totalExpense()) + ' = ' + freedomPct() + '%', ''],
      ['现金 / 储蓄 / 资产市值', fmt(state.cash) + ' / ' + fmt(state.savings) + ' / ' + fmt(assetsValue()), ''],
      ['总负债', fmt(totalDebt()), totalDebt() > 0 ? 'neg' : ''],
      ['净资产', fmt(netWorth()), netWorth() >= 0 ? 'pos' : 'neg']
    ].map(function (r) {
      if (r[0] === '—') return '<div class="sep"></div>';
      return '<div class="row"><span>' + r[0] + '</span><b class="' + r[2] + '">' + r[1] + '</b></div>';
    }).join('');

    return '<div class="report">' + rows + '</div>' +
      group('生活档位 · 当前「' + ls.name + '」：' + ls.desc, lsBtns) +
      group('净资产与被动收入曲线', chartHtml());
  }

  function renderPanel() {
    var tabs = [['bank', '🏦 银行'], ['assets', '🏘️ 资产'], ['report', '📊 报表']];
    els.tabs.innerHTML = tabs.map(function (t) {
      return '<button class="tab' + (activeTab === t[0] ? ' active' : '') +
        '" data-act="tab" data-arg="' + t[0] + '" type="button">' + t[1] + '</button>';
    }).join('');
    els.panel.innerHTML = activeTab === 'bank' ? bankHtml()
      : (activeTab === 'assets' ? assetsHtml() : reportHtml());
  }

  function render() {
    if (!state) return;
    renderBoard();
    renderStatement();
    renderHeader();
    renderPanel();
    renderLog();
    els.rollBtn.disabled = busy || state.status !== 'playing';
  }

  /* ================= 弹窗 ================= */
  function ask(html) {
    return new Promise(function (resolve) {
      els.dialog.innerHTML = html;
      els.overlay.classList.remove('hidden');
      els.overlay.scrollTop = 0;
      var btns = els.dialog.querySelectorAll('[data-choice]');
      btns.forEach(function (btn) {
        btn.addEventListener('click', function () {
          if (btn.disabled) return;
          els.overlay.classList.add('hidden');
          resolve(btn.getAttribute('data-choice'));
        });
      });
    });
  }

  function lessonHtml(lesson) {
    if (!lesson) return '';
    return '<div class="lesson">' +
      '<div class="lesson-title">💡 ' + lesson.title + '</div>' +
      '<div class="lesson-body">' + lesson.body + '</div>' +
      '</div>';
  }

  function headHtml(icon, title, typeName) {
    return '<div class="dialog-head">' +
      '<div class="dialog-icon">' + icon + '</div>' +
      '<div><div class="dialog-type">' + typeName + '</div>' +
      '<div class="dialog-title">' + title + '</div></div>' +
      '</div>';
  }

  function numBox(k, v, cls) {
    return '<div class="num-box"><div class="k">' + k + '</div>' +
      '<div class="v ' + (cls || '') + '">' + v + '</div></div>';
  }

  /* ================= 月度结算 ================= */
  function settlePayday() {
    var dp = debtParts();
    var flow = netSalary() + passiveNet() + savingsInterest() - livingCost() - dp.total;
    state.cash += flow;
    state.loans.forEach(function (l) {
      l.principal = Math.max(0, l.principal - loanParts(l).principal);
    });
    state.loans = state.loans.filter(function (l) { return l.principal > 0; });
    state.month += 1;
    state.history.push({
      m: state.month,
      nw: netWorth(),
      passive: passiveNet(),
      expense: totalExpense()
    });
    addLog(flow >= 0 ? 'good' : 'bad',
      '第 ' + state.month + ' 月结算：现金流 ' + fmt(flow) + '，现金 ' + fmt(state.cash));
    if (state.month % 12 === 0) annualAdjust();
  }

  function annualAdjust() {
    var raise = Math.round(state.salary * CONFIG.annualRaise / 10) * 10;
    var infl = Math.round(state.livingBase * CONFIG.annualInflation / 10) * 10;
    state.salary += raise;
    state.livingBase += infl;
    addLog('info', '年度调薪 +' + fmt(raise) + '，通胀使生活开支 +' + fmt(infl));
    learn(LESSONS.raise, '年度调薪');
  }

  /* ================= 事件：买资产 ================= */
  /* 每次落到生意格给两张卡，先选看哪一张 —— 机会成本也是决策 */
  function handleDeal(deck, typeName) {
    var c1 = drawCard(deck);
    var c2 = drawCard(deck);

    function pickItem(card, key) {
      var cat = ASSET_CATEGORIES[card.cat];
      var price = Math.round(card.price * state.discount);
      var down = Math.round(card.down * state.discount);
      var net = card.income - card.upkeep;
      var loan = price - down;
      var pay = loan > 0 ? Math.round(loan * (CONFIG.mortgageRate + CONFIG.amortize)) : 0;
      return '<button class="pick-item" data-choice="' + key + '" type="button">' +
        '<span class="pick-icon">' + card.icon + '</span>' +
        '<span class="pick-main">' +
        '<span class="pick-name">' + card.name +
        ' <span class="pill cat-' + card.cat + '">' + cat.icon + ' ' + cat.name + '</span></span>' +
        '<span class="pick-sub">总价 ' + fmt(price) + ' · 首付 ' + fmt(down) +
        (loan > 0 ? ' · 可贷款 ' + fmt(loan) : ' · 只能全款') + '</span>' +
        '<span class="pick-sub">净现金流 <b class="' + (net >= 0 ? 'pos' : 'neg') + '">' + fmt(net) +
        '/月</b>' + (loan > 0 ? ' · 贷款后 ' + fmt(net - pay) + '/月' : '') +
        ' · 回本 ' + (net > 0 ? Math.round(price / net) + ' 月' : '—') + '</span>' +
        '</span></button>';
    }

    var html = '<h2>' + typeName + ' · 二选一</h2>' +
      '<p class="sub">两个机会摆在你面前。钱只够抓一个，先看哪一个？</p>' +
      '<div class="pick-list">' + pickItem(c1, 'p0') + pickItem(c2, 'p1') + '</div>' +
      '<div class="btn-row"><button class="btn btn-ghost" data-choice="none" type="button">都不看</button></div>';

    return ask(html).then(function (key) {
      if (key === 'p0') return showDeal(c1, typeName);
      if (key === 'p1') return showDeal(c2, typeName);
      addLog('info', '跳过两个' + typeName + '机会');
    });
  }

  function showDeal(card, typeName) {
    learn(card.lesson, card.name);
    var cat = ASSET_CATEGORIES[card.cat];
    var price = Math.round(card.price * state.discount);
    var down = Math.round(card.down * state.discount);
    var loan = price - down;
    var net = card.income - card.upkeep;
    var payment = loan > 0 ? Math.round(loan * (CONFIG.mortgageRate + CONFIG.amortize)) : 0;
    var netLevered = net - payment;

    var canCash = state.cash >= price;
    var canLoan = loan > 0 && state.cash >= down && mortgageCapacity() >= loan;

    var reasons = [];
    if (!canCash) reasons.push('全款差 ' + fmt(price - state.cash));
    if (loan > 0 && state.cash < down) reasons.push('首付差 ' + fmt(down - state.cash));
    if (loan > 0 && mortgageCapacity() < loan) {
      reasons.push('抵押额度不足，需 ' + fmt(loan) + '，只剩 ' + fmt(mortgageCapacity()));
      learn(LESSONS.leverage, '抵押额度');
    }

    var payback = net > 0 ? Math.round(price / net) + ' 月' : '—';
    var paybackLoan = netLevered > 0 ? Math.round(down / netLevered) + ' 月' : '—';

    var cmp = '<table class="cmp"><thead><tr><th>方案</th><th>现金支出</th><th>每月影响</th><th>回本</th></tr></thead><tbody>' +
      '<tr><td>全款</td><td>-' + fmt(price) + '</td><td class="pos">+' + fmt(net) + '</td><td>' + payback + '</td></tr>' +
      (loan > 0
        ? '<tr><td>贷款 ' + Math.round(loan / price * 100) + '%</td><td>-' + fmt(down) + '</td><td class="' +
          (netLevered >= 0 ? 'pos' : 'neg') + '">' + (netLevered >= 0 ? '+' : '') + fmt(netLevered) +
          '（月供 ' + fmt(payment) + '）</td><td>' + paybackLoan + '</td></tr>'
        : '') +
      '</tbody></table>';

    var html = headHtml(card.icon, card.name, typeName + ' · ' + cat.icon + ' ' + cat.name) +
      '<p class="sub">' + card.desc + '</p>' +
      '<div class="numbers">' +
      numBox('总价', fmt(price)) +
      numBox('毛收入', '+' + fmt(card.income), 'pos') +
      numBox('维护税费', '-' + fmt(card.upkeep), 'neg') +
      numBox('净现金流', (net >= 0 ? '+' : '') + fmt(net), net >= 0 ? 'pos' : 'neg') +
      '</div>' +
      cmp +
      '<div class="numbers">' +
      numBox('你的现金', fmt(state.cash)) +
      numBox('抵押额度可用', fmt(mortgageCapacity())) +
      numBox('买入后被动收入', fmt(passiveNet() + net), 'pos') +
      '</div>' +
      lessonHtml(card.lesson) +
      (reasons.length ? '<div class="notice">' + reasons.join('；') + '</div>' : '') +
      '<div class="btn-row">' +
      '<button class="btn btn-ghost" data-choice="skip" type="button">不买</button>' +
      (loan > 0
        ? '<button class="btn btn-primary" data-choice="loan" type="button"' + (canLoan ? '' : ' disabled') + '>贷款买入</button>'
        : '') +
      '<button class="btn btn-primary" data-choice="cash" type="button"' + (canCash ? '' : ' disabled') + '>全款买入</button>' +
      '</div>';

    return ask(html).then(function (choice) {
      if (choice === 'cash' && canCash) {
        state.cash -= price;
        state.assets.push(makeAsset(card, price));
        addLog('good', '全款买入「' + card.name + '」，被动收入 +' + fmt(net) + '/月');
      } else if (choice === 'loan' && canLoan) {
        state.cash -= down;
        var a = makeAsset(card, price);
        var l = {
          id: seq++, type: 'mortgage', principal: loan,
          label: card.name + '抵押贷款', assetId: a.id
        };
        a.loanId = l.id;
        state.loans.push(l);
        state.assets.push(a);
        learn(LESSONS.mortgage, card.name);
        addLog('good', '贷款买入「' + card.name + '」：首付 ' + fmt(down) +
          '，贷款 ' + fmt(loan) + '，净现金流 +' + fmt(netLevered) + '/月');
      } else {
        addLog('info', '放弃「' + card.name + '」');
      }
    });
  }

  /* ================= 事件：市场风云 ================= */
  function applyEffect(e) {
    switch (e.type) {
      case 'cash':
        state.cash += e.amount;
        return '现金 ' + (e.amount >= 0 ? '+' : '') + fmt(e.amount);
      case 'perAsset':
        var g = e.amount * state.assets.length;
        state.cash += g;
        return state.assets.length
          ? '持有 ' + state.assets.length + ' 项资产，现金 +' + fmt(g)
          : '没有资产，这次红利与你无关';
      case 'livingUp':
        state.livingExtra += e.amount;
        return '生活开支永久 +' + fmt(e.amount) + '/月';
      case 'livingDown':
        var cut = Math.min(e.amount, state.livingExtra + 100);
        state.livingExtra -= cut;
        return '生活开支永久 -' + fmt(cut) + '/月';
      case 'rate':
        state.rateAdj += e.delta;
        return '所有贷款利率 ' + (e.delta >= 0 ? '+' : '') + (e.delta * 100).toFixed(1) + ' 个百分点';
      case 'taxUp':
        state.taxExtra += e.delta;
        return '工资税率 +' + Math.round(e.delta * 100) + ' 个百分点';
      case 'value':
        var cats = e.cat === 'all' ? Object.keys(state.market.value) : [e.cat];
        cats.forEach(function (c) {
          state.market.value[c] = clamp(state.market.value[c] * (1 + e.delta), 0.4, 2.5);
        });
        return (e.cat === 'all' ? '全部资产' : ASSET_CATEGORIES[e.cat].name + '类资产') +
          '市值 ' + (e.delta >= 0 ? '+' : '') + Math.round(e.delta * 100) + '%';
      case 'income':
        var icats = e.cat === 'all' ? Object.keys(state.market.income) : [e.cat];
        icats.forEach(function (c) {
          state.market.income[c] = clamp(state.market.income[c] * (1 + e.delta), 0.3, 2);
        });
        return (e.cat === 'all' ? '全部资产' : ASSET_CATEGORIES[e.cat].name + '类资产') +
          '收入 ' + (e.delta >= 0 ? '+' : '') + Math.round(e.delta * 100) + '%';
      case 'upkeep':
        state.market.upkeep = clamp(state.market.upkeep * (1 + e.delta), 0.5, 3);
        return '全部资产维护费 ' + (e.delta >= 0 ? '+' : '') + Math.round(e.delta * 100) + '%';
      default:
        return '';
    }
  }

  function handleMarket() {
    var card = drawCard(MARKET_CARDS);
    learn(card.lesson, card.name);
    var before = { passive: passiveNet(), nw: netWorth(), living: livingCost(), debt: debtPayment() };
    var lines = card.effects.map(function (e) { return applyEffect(e); });

    var html = headHtml(card.icon, card.name, '市场风云') +
      '<p class="sub">' + card.desc + '</p>' +
      '<ul class="effect-list">' + lines.map(function (t) { return '<li>' + t + '</li>'; }).join('') + '</ul>' +
      '<div class="numbers">' +
      numBox('被动收入', fmt(before.passive) + ' → ' + fmt(passiveNet()),
        passiveNet() >= before.passive ? 'pos' : 'neg') +
      numBox('净资产', fmt(before.nw) + ' → ' + fmt(netWorth()),
        netWorth() >= before.nw ? 'pos' : 'neg') +
      '</div>' +
      '<div class="numbers">' +
      numBox('生活开支', fmt(before.living) + ' → ' + fmt(livingCost()),
        livingCost() > before.living ? 'neg' : '') +
      numBox('贷款月供', fmt(before.debt) + ' → ' + fmt(debtPayment()),
        debtPayment() > before.debt ? 'neg' : '') +
      '</div>' +
      lessonHtml(card.lesson) +
      '<div class="btn-row"><button class="btn btn-primary" data-choice="ok" type="button">知道了</button></div>';

    var negative = passiveNet() < before.passive || livingCost() > before.living || debtPayment() > before.debt;
    addLog(negative ? 'bad' : 'good', '市场风云「' + card.name + '」：' + lines.join('；'));
    return ask(html);
  }

  /* ================= 事件：额外支出 ================= */
  function handleExpense() {
    var card = drawCard(EXPENSE_CARDS);
    learn(card.lesson, card.name);
    var short = card.amount - state.cash;

    if (short <= 0) {
      state.cash -= card.amount;
      addLog('bad', '额外支出「' + card.name + '」-' + fmt(card.amount));
      var html = headHtml(card.icon, card.name, '额外支出') +
        '<p class="sub">' + card.desc + '</p>' +
        '<div class="numbers">' +
        numBox('支出', '-' + fmt(card.amount), 'neg') +
        numBox('剩余现金', fmt(state.cash), state.cash >= 0 ? '' : 'neg') +
        '</div>' +
        lessonHtml(card.lesson) +
        '<div class="btn-row"><button class="btn btn-primary" data-choice="ok" type="button">支付</button></div>';
      return ask(html);
    }

    /* 现金不够：三种处理方式 */
    var cap = creditCapacity();
    learn(LESSONS.card, '信用卡');
    var html2 = headHtml(card.icon, card.name, '额外支出 · 现金不足') +
      '<p class="sub">' + card.desc + '。但你手上只有 ' + fmt(state.cash) + '，还差 ' + fmt(short) + '。</p>' +
      '<div class="numbers">' +
      numBox('应付', '-' + fmt(card.amount), 'neg') +
      numBox('现金', fmt(state.cash)) +
      numBox('信用额度可用', fmt(cap)) +
      '</div>' +
      lessonHtml(card.lesson) +
      '<div class="btn-col">' +
      '<button class="btn btn-primary" data-choice="card" type="button"' + (cap >= short ? '' : ' disabled') +
      '>刷信用卡（新增 ' + fmt(short) + ' 欠款，月息 2%）</button>' +
      (state.assets.length
        ? '<button class="btn btn-ghost" data-choice="sell" type="button">卖出资产筹款</button>' : '') +
      '<button class="btn btn-ghost" data-choice="owe" type="button">先欠着（信用分 -40）</button>' +
      '</div>';

    return ask(html2).then(function (c) {
      if (c === 'card') {
        state.cash -= card.amount;
        state.loans.push({ id: seq++, type: 'card', principal: short, label: '信用卡欠款' });
        state.cash += short;
        addLog('bad', '刷卡支付「' + card.name + '」，新增欠款 ' + fmt(short) + '（月息 2%）');
        return;
      }
      if (c === 'sell') {
        return sellAssetDialog(true).then(function () {
          if (state.cash >= card.amount) {
            state.cash -= card.amount;
            addLog('bad', '卖出资产后支付「' + card.name + '」-' + fmt(card.amount));
          } else {
            state.cash -= card.amount;
            addLog('bad', '卖出后仍不够，欠下「' + card.name + '」' + fmt(card.amount - state.cash));
          }
        });
      }
      state.cash -= card.amount;
      state.creditScore = Math.max(300, state.creditScore - 40);
      addLog('bad', '「' + card.name + '」没付上，逾期，信用分 -40');
    });
  }

  /* ================= 事件：机会 ================= */
  function benefitText(b, bonus) {
    switch (b.type) {
      case 'discount': return '今后投资价格打 ' + (b.rate * 10) + ' 折';
      case 'salaryUp': return '工资 +' + fmt(Math.round(b.amount * bonus / 10) * 10) + '/月';
      case 'salaryPct': return '工资 +' + Math.round(b.rate * bonus * 100) + '%';
      case 'cashflowUp': return '被动收入 +' + fmt(Math.round(b.amount * bonus / 10) * 10) + '/月';
      case 'cash': return '现金 +' + fmt(Math.round(b.amount * bonus / 10) * 10);
      case 'asset': return '获得资产「' + b.asset.name + '」，每月净现金流 ' + fmt(b.asset.income - b.asset.upkeep);
      default: return '';
    }
  }

  function handleChance() {
    var ls = lifestyleObj();
    if (ls.miss > 0 && Math.random() < ls.miss) {
      learn(LESSONS.lifestyle, '生活档位');
      addLog('bad', '生活紧缩，错失一次机会');
      return ask(headHtml('🍂', '错失机会', '机会') +
        '<p class="sub">紧缩的生活让你少出门、少社交。一个本可以抓住的机会，擦肩而过。</p>' +
        lessonHtml(LESSONS.lifestyle) +
        '<div class="btn-row"><button class="btn btn-primary" data-choice="ok" type="button">可惜</button></div>');
    }

    var card = drawCard(CHANCE_CARDS);
    learn(card.lesson, card.name);
    var canPay = state.cash >= card.cost;
    var bonusNote = ls.bonus > 1 ? '（品质生活加成：收益 ×' + ls.bonus + '）' : '';

    var html = headHtml(card.icon, card.name, '机会') +
      '<p class="sub">' + card.desc + bonusNote + '</p>' +
      '<div class="numbers">' +
      numBox('投入', fmt(card.cost)) +
      numBox('回报', benefitText(card.benefit, ls.bonus), 'pos') +
      numBox('你的现金', fmt(state.cash)) +
      '</div>' +
      lessonHtml(card.lesson) +
      (canPay ? '' : '<div class="notice">现金不足 ' + fmt(card.cost - state.cash) + '。可以先去「银行」页借钱或取储蓄。</div>') +
      '<div class="btn-row">' +
      '<button class="btn btn-ghost" data-choice="skip" type="button">放弃</button>' +
      '<button class="btn btn-primary" data-choice="take" type="button"' + (canPay ? '' : ' disabled') + '>投入</button>' +
      '</div>';

    return ask(html).then(function (choice) {
      if (choice !== 'take' || !canPay) {
        addLog('info', '放弃机会「' + card.name + '」');
        return;
      }
      state.cash -= card.cost;
      var b = card.benefit, amt;
      if (b.type === 'discount') {
        state.discount = Math.min(state.discount, b.rate);
      } else if (b.type === 'salaryUp') {
        amt = Math.round(b.amount * ls.bonus / 10) * 10;
        state.salary += amt;
      } else if (b.type === 'salaryPct') {
        amt = Math.round(state.salary * b.rate * ls.bonus / 10) * 10;
        state.salary += amt;
      } else if (b.type === 'cashflowUp') {
        amt = Math.round(b.amount * ls.bonus / 10) * 10;
        state.sideIncome += amt;
      } else if (b.type === 'cash') {
        amt = Math.round(b.amount * ls.bonus / 10) * 10;
        state.cash += amt;
      } else if (b.type === 'asset') {
        state.assets.push(makeAsset(b.asset, card.cost));
      }
      addLog('good', '把握机会「' + card.name + '」：' + benefitText(b, ls.bonus));
    });
  }

  /* ================= 事件：慈善 ================= */
  function handleCharity() {
    learn(CHARITY.lesson, '慈善事业');
    var canDonate = state.cash >= CHARITY.minCash;
    var amount = Math.round(state.cash * CHARITY.rate);

    var html = headHtml('❤️', '慈善事业', '慈善') +
      '<p class="sub">' + CHARITY.desc + '</p>' +
      '<div class="numbers">' +
      numBox('捐赠金额', fmt(amount), 'neg') +
      numBox('你的现金', fmt(state.cash)) +
      numBox('信用分', state.creditScore + ' → ' + Math.min(850, state.creditScore + CHARITY.creditGain), 'pos') +
      '</div>' +
      lessonHtml(CHARITY.lesson) +
      (canDonate ? '' : '<div class="notice">现金不足 ' + fmt(CHARITY.minCash) + '，无法捐赠</div>') +
      '<div class="btn-row">' +
      '<button class="btn btn-ghost" data-choice="skip" type="button">不捐</button>' +
      '<button class="btn btn-primary" data-choice="donate" type="button"' + (canDonate ? '' : ' disabled') + '>捐赠</button>' +
      '</div>';

    return ask(html).then(function (choice) {
      if (choice === 'donate' && canDonate) {
        state.cash -= amount;
        state.extraDie = true;
        state.creditScore = Math.min(850, state.creditScore + CHARITY.creditGain);
        addLog('good', '捐赠 ' + fmt(amount) + '：下次掷 3 颗骰子，信用分 +' + CHARITY.creditGain);
      } else {
        addLog('info', '没有捐赠');
      }
    });
  }

  /* ================= 事件：税务申报 ================= */
  function handleTax() {
    learn(LESSONS.tax, '税务申报');
    var base = Math.round(passiveNet() * TAX_RULES.assetTaxRate);

    if (base <= 0) {
      addLog('info', '税务申报：没有资产收益，本期无需缴税');
      return ask(headHtml('🧾', '本期无需缴税', '税务申报') +
        '<p class="sub">你目前没有资产收益。工资税已经每月自动从工资里预扣了。</p>' +
        '<div class="numbers">' +
        numBox('本月工资税', '-' + fmt(salaryTax()), 'neg') +
        numBox('被动收入', fmt(passiveNet())) +
        '</div>' +
        lessonHtml(LESSONS.tax) +
        '<div class="btn-row"><button class="btn btn-primary" data-choice="ok" type="button">知道了</button></div>');
    }

    var half = Math.round(base * TAX_RULES.deductRate);
    var hasLoan = state.loans.length > 0;
    var canPay = state.cash >= base;
    var canDeduct = hasLoan && state.cash >= half;

    var html = headHtml('🧾', '资产收益报税', '税务申报') +
      '<p class="sub">' + TAX_RULES.desc + '本期应缴资产税 ' + fmt(base) + '。</p>' +
      '<div class="numbers">' +
      numBox('应缴税额', '-' + fmt(base), 'neg') +
      numBox('你的现金', fmt(state.cash)) +
      numBox('被动收入', fmt(passiveNet()), 'pos') +
      '</div>' +
      '<ul class="effect-list">' +
      '<li>如实缴纳：付 ' + fmt(base) + '，信用分不受影响</li>' +
      '<li>利息抵扣：有贷款时可用贷款利息抵税，只付 ' + fmt(half) + '，信用分 +5</li>' +
      '<li>隐瞒不报：省下 ' + fmt(base) + '，但有 ' + Math.round(TAX_RULES.auditRisk * 100) +
      '% 概率被稽查，补税 + 罚金 ' + fmt(base * (1 + TAX_RULES.penalty)) + '，信用分 -' + TAX_RULES.creditHit + '</li>' +
      '</ul>' +
      lessonHtml(LESSONS.tax) +
      '<div class="btn-row">' +
      '<button class="btn btn-ghost" data-choice="evade" type="button">隐瞒不报</button>' +
      '<button class="btn btn-ghost" data-choice="deduct" type="button"' + (canDeduct ? '' : ' disabled') +
      '>利息抵扣 ' + fmt(half) + '</button>' +
      '<button class="btn btn-primary" data-choice="pay" type="button"' + (canPay ? '' : ' disabled') +
      '>如实缴纳 ' + fmt(base) + '</button>' +
      '</div>';

    return ask(html).then(function (c) {
      if (c === 'pay' && canPay) {
        state.cash -= base;
        addLog('bad', '如实缴纳资产税 ' + fmt(base));
        return;
      }
      if (c === 'deduct' && canDeduct) {
        state.cash -= half;
        state.creditScore = Math.min(850, state.creditScore + 5);
        addLog('info', '用贷款利息抵扣，只缴税 ' + fmt(half) + '，信用分 +5');
        return;
      }
      /* 隐瞒 */
      if (Math.random() < TAX_RULES.auditRisk) {
        var fine = Math.round(base * (1 + TAX_RULES.penalty));
        state.cash -= fine;
        state.creditScore = Math.max(300, state.creditScore - TAX_RULES.creditHit);
        addLog('bad', '税务稽查！补税加罚金 -' + fmt(fine) + '，信用分 -' + TAX_RULES.creditHit);
        return ask(headHtml('🚨', '被税务稽查', '税务申报') +
          '<p class="sub">隐瞒的资产收益被查出来了。补税 ' + fmt(base) + '，罚金 ' +
          fmt(base * TAX_RULES.penalty) + '，信用分 -' + TAX_RULES.creditHit + '。</p>' +
          '<div class="numbers">' +
          numBox('合计支出', '-' + fmt(fine), 'neg') +
          numBox('剩余现金', fmt(state.cash), state.cash >= 0 ? '' : 'neg') +
          numBox('信用分', String(state.creditScore), 'neg') +
          '</div>' +
          lessonHtml(LESSONS.tax) +
          '<div class="btn-row"><button class="btn btn-primary" data-choice="ok" type="button">认罚</button></div>');
      }
      addLog('good', '隐瞒资产收益 ' + fmt(base) + '，侥幸没被查');
      return ask(headHtml('😅', '侥幸过关', '税务申报') +
        '<p class="sub">这次没被查到，省下 ' + fmt(base) + '。但风险一直在，下次未必这么幸运。</p>' +
        lessonHtml(LESSONS.tax) +
        '<div class="btn-row"><button class="btn btn-primary" data-choice="ok" type="button">知道了</button></div>');
    });
  }

  /* ================= 现金流断裂处理 ================= */
  function handleDeficit(guard) {
    guard = guard || 0;
    if (state.cash >= 0) return Promise.resolve();
    if (guard > 8) {
      state.status = 'lost';
      return showLose();
    }
    var need = -state.cash;
    var cap = creditCapacity();
    var canBorrow = cap >= 100;
    var canSell = state.assets.length > 0;
    learn(LESSONS.deficit, '现金流断裂');

    var html = headHtml('🚨', '现金流断裂', '紧急状况') +
      '<p class="sub">现金为负，缺口 ' + fmt(need) + '。现实中这就是被银行催收的时刻：资产再多，账上没钱一样会违约。</p>' +
      '<div class="numbers">' +
      numBox('缺口', fmt(need), 'neg') +
      numBox('可借额度', fmt(cap)) +
      numBox('净资产', fmt(netWorth())) +
      '</div>' +
      lessonHtml(LESSONS.deficit) +
      '<div class="btn-col">' +
      (canBorrow
        ? '<button class="btn btn-primary" data-choice="borrow" type="button">应急信用贷款 ' +
          fmt(Math.min(cap, roundUp(need, 100))) + '（信用分 -30）</button>'
        : '') +
      (canSell
        ? '<button class="btn btn-ghost" data-choice="sell" type="button">卖出资产筹款</button>'
        : '') +
      '<button class="btn btn-ghost" data-choice="bankrupt" type="button">宣布破产</button>' +
      '</div>';

    return ask(html).then(function (c) {
      if (c === 'borrow') {
        var amt = borrowCredit(Math.min(cap, roundUp(need, 100)));
        state.creditScore = Math.max(300, state.creditScore - 30);
        addLog('bad', '被迫借入应急贷款 ' + fmt(amt) + '，信用分 -30');
        return handleDeficit(guard + 1);
      }
      if (c === 'sell') {
        return sellAssetDialog(true).then(function () { return handleDeficit(guard + 1); });
      }
      state.status = 'lost';
      return showLose();
    });
  }

  /* ================= 主动决策动作 ================= */
  function borrowCredit(amount) {
    var amt = Math.min(amount, creditCapacity());
    if (amt <= 0) return 0;
    state.loans.push({ id: seq++, type: 'credit', principal: amt, label: '信用贷款' });
    state.cash += amt;
    learn(LESSONS.borrow, '信用贷款');
    return amt;
  }

  function repayLoan(loanId, amount) {
    var l = findLoan(loanId);
    if (!l) return 0;
    var amt = amount === 'all' ? l.principal : Math.min(Number(amount), l.principal);
    amt = Math.min(amt, state.cash);
    if (amt <= 0) return 0;
    state.cash -= amt;
    l.principal -= amt;
    if (l.principal <= 0) {
      state.loans = state.loans.filter(function (x) { return x.id !== loanId; });
    }
    learn(LESSONS.repay, '提前还款');
    return amt;
  }

  function deposit(amount) {
    var amt = amount === 'all' ? state.cash : Math.min(Number(amount), state.cash);
    if (amt <= 0) return 0;
    state.cash -= amt;
    state.savings += amt;
    learn(LESSONS.savings, '储蓄账户');
    return amt;
  }

  function withdraw(amount) {
    var amt = amount === 'all' ? state.savings : Math.min(Number(amount), state.savings);
    if (amt <= 0) return 0;
    state.savings -= amt;
    state.cash += amt;
    return amt;
  }

  function expandAsset(assetId) {
    var a = findAsset(assetId);
    if (!a) return 0;
    var cost = Math.round(a.price * a.scale * CONFIG.expandRatio * state.discount);
    if (state.cash < cost) return 0;
    state.cash -= cost;
    a.scale += CONFIG.expandRatio;
    a.costBasis += cost;
    learn(LESSONS.expand, a.name);
    addLog('good', '扩张「' + a.name + '」至 ×' + a.scale.toFixed(1) + '，投入 ' + fmt(cost));
    return cost;
  }

  function sellAsset(assetId) {
    var a = findAsset(assetId);
    if (!a) return null;
    var c = saleCalc(a);
    state.cash += c.net;
    state.assets = state.assets.filter(function (x) { return x.id !== assetId; });
    state.loans = state.loans.filter(function (l) { return l.assetId !== assetId; });
    if (c.payoff > 0) state.creditScore = Math.min(850, state.creditScore + 5);
    learn(LESSONS.sell, a.name);
    addLog(c.net >= 0 ? 'good' : 'bad', '卖出「' + a.name + '」，到手 ' + fmt(c.net));
    return c;
  }

  function sellAssetDialog(forced) {
    if (!state.assets.length) return Promise.resolve();
    var rows = state.assets.map(function (a) {
      var c = saleCalc(a);
      return '<button class="sale-item" data-choice="sell:' + a.id + '" type="button">' +
        '<span class="sale-icon">' + a.icon + '</span>' +
        '<span class="sale-main"><span class="sale-name">' + a.name +
        (a.scale > 1 ? ' ×' + a.scale.toFixed(1) : '') + '</span>' +
        '<span class="sale-sub">市值 ' + fmt(c.gross) + ' · 成本 ' + fmt(a.costBasis) +
        ' · 交易费 ' + fmt(c.fee) + ' · 税 ' + fmt(c.tax) +
        (c.payoff ? ' · 还贷 ' + fmt(c.payoff) : '') + '</span></span>' +
        '<span class="sale-net ' + (c.net >= 0 ? 'pos' : 'neg') + '">' + fmt(c.net) + '</span></button>';
    }).join('');

    var html = '<h2>' + (forced ? '卖出资产筹款' : '卖出资产') + '</h2>' +
      '<p class="sub">成交价按当前市值，扣除 ' + Math.round(CONFIG.sellFee * 100) +
      '% 交易成本、' + Math.round(CONFIG.capitalGainsTax * 100) +
      '% 资本利得税，并还清该资产的抵押贷款。</p>' +
      '<div class="sale-list">' + rows + '</div>' +
      '<div class="btn-row"><button class="btn btn-ghost" data-choice="cancel" type="button">' +
      (forced ? '返回' : '取消') + '</button></div>';

    return ask(html).then(function (c) {
      if (c.indexOf('sell:') !== 0) return;
      var res = sellAsset(Number(c.slice(5)));
      if (res) toast('已卖出，到手 ' + fmt(res.net));
      if (forced && state.cash < 0 && state.assets.length) return sellAssetDialog(true);
    });
  }

  /* ---------- 面板事件 ---------- */
  function onPanelClick(e) {
    var btn = e.target.closest ? e.target.closest('[data-act]') : null;
    if (!btn || btn.disabled) return;
    if (!state || state.status !== 'playing') return;
    var act = btn.getAttribute('data-act');
    var arg = btn.getAttribute('data-arg');

    if (act === 'tab') {
      activeTab = arg;
      render();
      return;
    }
    if (busy) {
      toast('先完成当前回合');
      return;
    }

    if (act === 'borrow') {
      var amt = borrowCredit(arg === 'max' ? creditCapacity() : Number(arg));
      if (amt > 0) {
        addLog('info', '借入信用贷款 ' + fmt(amt) + '，月供增加');
        toast('已借入 ' + fmt(amt));
      } else {
        toast('额度已用尽');
      }
    } else if (act === 'repay') {
      var parts = arg.split(':');
      var paid = repayLoan(Number(parts[0]), parts[1]);
      if (paid > 0) {
        addLog('good', '提前还款 ' + fmt(paid));
        toast('已还款 ' + fmt(paid));
      } else {
        toast('现金不够还款');
      }
    } else if (act === 'deposit') {
      var d = deposit(arg);
      toast(d > 0 ? '已存入 ' + fmt(d) : '现金不足');
    } else if (act === 'withdraw') {
      var w = withdraw(arg);
      toast(w > 0 ? '已取出 ' + fmt(w) : '储蓄为空');
    } else if (act === 'lifestyle') {
      if (state.lifestyle !== arg) {
        state.lifestyle = arg;
        learn(LESSONS.lifestyle, '生活档位');
        addLog('info', '生活档位切换为「' + lifestyleObj().name + '」，每月开支 ' + fmt(livingCost()));
      }
    } else if (act === 'expand') {
      var cost = expandAsset(Number(arg));
      if (cost > 0) toast('已扩张，投入 ' + fmt(cost));
      else toast('现金不足');
    } else if (act === 'research') {
      if (state.cash < RESEARCH.cost) {
        toast('现金不足');
        return;
      }
      state.cash -= RESEARCH.cost;
      state.lastResearch = state.month;
      learn(RESEARCH.lesson, '市场调研');
      addLog('info', '花 ' + fmt(RESEARCH.cost) + ' 做市场调研，获得一次投资机会');
      render();
      var deck = arg === 'big' ? BIG_DEALS : SMALL_DEALS;
      var name = arg === 'big' ? '大生意' : '小生意';
      handleDeal(deck, name).then(function () {
        render();
        if (state.cash < 0) return handleDeficit().then(render);
      });
      return;
    } else if (act === 'sell') {
      sellAssetDialog(false).then(function () {
        render();
        if (state.cash < 0) return handleDeficit().then(render);
      });
      return;
    }

    render();
    if (state.cash < 0) handleDeficit().then(render);
  }

  /* ================= 掷骰与移动 ================= */
  function rollDice() {
    return new Promise(function (resolve) {
      var count = state.extraDie ? 3 : 2;
      state.extraDie = false;
      els.dice.innerHTML = '';
      var nodes = [];
      for (var i = 0; i < count; i++) {
        var d = document.createElement('div');
        d.className = 'die rolling';
        d.textContent = '?';
        els.dice.appendChild(d);
        nodes.push(d);
      }
      setTimeout(function () {
        var total = 0;
        var values = [];
        nodes.forEach(function (d) {
          var v = Math.floor(Math.random() * 6) + 1;
          values.push(v);
          total += v;
          d.classList.remove('rolling');
          d.textContent = String(v);
        });
        resolve({ total: total, values: values });
      }, 450);
    });
  }

  function move(steps) {
    var chain = Promise.resolve();
    for (var i = 0; i < steps; i++) {
      chain = chain.then(function () {
        state.pos = (state.pos + 1) % BOARD.length;
        renderBoard();
        if (BOARD[state.pos].type === 'payday') {
          settlePayday();
          render();
        }
        return sleep(120);
      });
    }
    return chain;
  }

  function handleLanding() {
    var type = BOARD[state.pos].type;
    if (type === 'small') return handleDeal(SMALL_DEALS, '小生意');
    if (type === 'big') return handleDeal(BIG_DEALS, '大生意');
    if (type === 'market') return handleMarket();
    if (type === 'expense') return handleExpense();
    if (type === 'chance') return handleChance();
    if (type === 'charity') return handleCharity();
    if (type === 'tax') return handleTax();
    return Promise.resolve();
  }

  /* ================= 胜负 ================= */
  function checkEnd() {
    if (isFree()) {
      state.status = 'won';
      return showWin();
    }
    if (state.cash < 0) {
      return handleDeficit().then(function () {
        if (state.status === 'playing' && state.cash < 0) {
          state.status = 'lost';
          return showLose();
        }
        if (state.status === 'playing' && isFree()) {
          state.status = 'won';
          return showWin();
        }
      });
    }
    return Promise.resolve();
  }

  function rating() {
    if (state.month <= 60) return 'S';
    if (state.month <= 96) return 'A';
    if (state.month <= 144) return 'B';
    return 'C';
  }

  function showWin() {
    learn(LESSONS.freedom, '财务自由');
    addLog('good', '达成财务自由！');
    render();
    var html = '<div class="dialog-head"><div class="dialog-icon">🏆</div>' +
      '<div><div class="dialog-type">游戏结束 · 评级 ' + rating() + '</div>' +
      '<div class="dialog-title">财务自由！</div></div></div>' +
      '<p class="sub">你的被动收入已经覆盖全部支出（生活开支 + 贷款月供），不再需要靠工资生活。</p>' +
      '<div class="summary">' +
      '<div class="row"><span>用时</span><b>' + state.month + ' 个月 / ' + state.rolls + ' 次掷骰</b></div>' +
      '<div class="row"><span>被动收入</span><b class="pos">' + fmt(passiveNet()) + '/月</b></div>' +
      '<div class="row"><span>总支出</span><b>' + fmt(totalExpense()) + '/月</b></div>' +
      '<div class="row"><span>持有资产</span><b>' + state.assets.length + ' 项（' + fmt(assetsValue()) + '）</b></div>' +
      '<div class="row"><span>总负债</span><b class="' + (totalDebt() > 0 ? 'neg' : '') + '">' + fmt(totalDebt()) + '</b></div>' +
      '<div class="row"><span>净资产</span><b class="pos">' + fmt(netWorth()) + '</b></div>' +
      '<div class="row"><span>现金 / 储蓄</span><b>' + fmt(state.cash) + ' / ' + fmt(state.savings) + '</b></div>' +
      '<div class="row"><span>信用分</span><b>' + state.creditScore + '</b></div>' +
      '<div class="row"><span>学到的知识点</span><b>' + state.knowledge.length + ' 个</b></div>' +
      '</div>' +
      lessonHtml(LESSONS.freedom) +
      '<div class="btn-row">' +
      '<button class="btn btn-ghost" data-choice="knowledge" type="button">看知识手册</button>' +
      '<button class="btn btn-primary" data-choice="again" type="button">再来一局</button>' +
      '</div>';
    return ask(html).then(function (choice) {
      if (choice === 'knowledge') return showKnowledge().then(startGame);
      return startGame();
    });
  }

  function showLose() {
    addLog('bad', '现金为负，破产了');
    render();
    var html = '<div class="dialog-head"><div class="dialog-icon">💸</div>' +
      '<div><div class="dialog-type">游戏结束</div><div class="dialog-title">破产了</div></div></div>' +
      '<p class="sub">现金流彻底断裂，被迫出局。现实中，破产很少是因为资不抵债，多数是因为账上没钱。</p>' +
      '<div class="summary">' +
      '<div class="row"><span>坚持了</span><b>' + state.month + ' 个月</b></div>' +
      '<div class="row"><span>被动收入</span><b>' + fmt(passiveNet()) + '/月</b></div>' +
      '<div class="row"><span>总支出</span><b>' + fmt(totalExpense()) + '/月</b></div>' +
      '<div class="row"><span>持有资产</span><b>' + state.assets.length + ' 项（' + fmt(assetsValue()) + '）</b></div>' +
      '<div class="row"><span>总负债</span><b class="neg">' + fmt(totalDebt()) + '</b></div>' +
      '<div class="row"><span>净资产</span><b class="' + (netWorth() >= 0 ? 'pos' : 'neg') + '">' + fmt(netWorth()) + '</b></div>' +
      '</div>' +
      '<div class="lesson"><div class="lesson-title">💡 复盘</div>' +
      '<div class="lesson-body">检查三件事：一是贷款月供是否压垮了现金流（用满额度买资产，收入下滑时最容易断裂）；' +
      '二是有没有留 3-6 个月支出的应急金；三是生活开支是否随收入一起膨胀。</div></div>' +
      '<div class="btn-row"><button class="btn btn-primary" data-choice="again" type="button">重新开始</button></div>';
    return ask(html).then(startGame);
  }

  function showKnowledge() {
    var items = state.knowledge.map(function (k) {
      return '<div class="know-item">' +
        '<div class="know-from">来自：' + k.from + '</div>' +
        '<div class="know-title">' + k.title + '</div>' +
        '<div class="know-body">' + k.body + '</div>' +
        '</div>';
    }).join('');

    var html = '<h2>📘 知识手册</h2>' +
      '<p class="sub">你每做一次决策、每遇到一张卡，都会收录一条对应的经济学原理。共 ' +
      state.knowledge.length + ' 条。</p>' +
      (items ? '<div class="know-list">' + items + '</div>'
        : '<div class="empty">还没有学到知识点，先玩几轮吧</div>') +
      '<div class="btn-row"><button class="btn btn-primary" data-choice="ok" type="button">关闭</button></div>';
    return ask(html);
  }

  function showRules() {
    var html = '<h2>📖 规则</h2>' +
      '<div class="rules">' +
      '<h3>目标</h3><p>被动收入 &gt; 生活开支 + 贷款月供，即财务自由。</p>' +
      '<h3>每月结算（每经过一个发薪日）</h3>' +
      '<p>现金 += 税后工资 + 被动收入 + 储蓄利息 − 生活开支 − 贷款月供。' +
      '贷款月供 = 利息 + 最低还本，本金逐月减少。每年工资 +5%，生活开支 +3%（通胀）。</p>' +
      '<h3>资产</h3>' +
      '<p>每项资产有总价、首付、每月毛收入、每月维护税费。净现金流 = 毛收入 − 维护税费。' +
      '资产市值随市场波动，卖出时扣 3% 交易成本和 20% 资本利得税，并还清对应抵押贷款。可用现金「扩张」提高规模。</p>' +
      '<h3>三档贷款</h3>' +
      '<p>抵押贷款月息 0.5%（买资产时自动产生，额度 = 税后年薪 × 5）；信用贷款月息 1.2%（无抵押，额度随信用分浮动）；' +
      '信用卡月息 2%（应急用，最贵）。所有贷款每月自动付息还本，也可随时提前还款省利息。</p>' +
      '<h3>棋盘格</h3>' +
      '<p>小生意 / 大生意（每次给两张卡，二选一：全款、贷款或放弃）、市场风云（影响利率、市值、收入）、额外支出（现金不够时可选刷卡、卖资产或逾期）、' +
      '机会（培训、副业、合伙）、税务申报（缴税、利息抵扣或冒险隐瞒）、慈善（换 3 颗骰子和信用分）。</p>' +
      '<h3>破产</h3>' +
      '<p>现金为负时，可借应急贷款、卖资产，或宣布破产。资产再多，账上没钱也会出局。</p>' +
      '<h3>你随时能做的决策</h3>' +
      '<p>银行页：借钱、提前还款、存取储蓄。资产页：市场调研（花 $' + RESEARCH.cost +
      ' 立即获得一次投资机会，每 ' + RESEARCH.cooldown + ' 个月一次）、卖出、扩张。报表页：切换生活档位（紧缩省 20% 但会错失机会，品质多花 30% 但机会收益 +20%）。</p>' +
      '</div>' +
      '<div class="btn-row"><button class="btn btn-primary" data-choice="ok" type="button">关闭</button></div>';
    return ask(html);
  }

  /* ================= 流程控制 ================= */
  function chooseProfession() {
    var items = PROFESSIONS.map(function (p) {
      var tax = 0, prev = 0;
      CONFIG.taxBrackets.forEach(function (b) {
        if (p.salary <= prev) return;
        tax += (Math.min(p.salary, b.upTo) - prev) * b.rate;
        prev = b.upTo;
      });
      var net = p.salary - Math.round(tax);
      return '<button class="prof-item" data-choice="' + p.id + '" type="button">' +
        '<span class="prof-icon">' + p.icon + '</span>' +
        '<span class="prof-main"><span class="prof-name">' + p.name + '</span>' +
        '<span class="prof-desc">' + p.desc + '</span></span>' +
        '<span class="prof-nums">工资 ' + fmt(p.salary) + '<br>税后 ' + fmt(net) +
        '<br>生活开支 ' + fmt(p.living) + '<br>现金流 <b>' + fmt(net - p.living) + '</b>' +
        '<br>抵押额度 ' + fmt(net * 12 * CONFIG.mortgageYears) + '</span>' +
        '</button>';
    }).join('');

    var html = '<h2>选择你的职业</h2>' +
      '<p class="sub">起点不同，能撬动的资产规模也不同。目标：让被动收入覆盖生活开支和贷款月供。</p>' +
      '<div class="prof-list">' + items + '</div>';

    return ask(html).then(function (id) {
      var p = PROFESSIONS.filter(function (x) { return x.id === id; })[0] || PROFESSIONS[0];
      state = {
        profession: p,
        cash: p.cash,
        savings: 0,
        salary: p.salary,
        livingBase: p.living,
        livingExtra: 0,
        lifestyle: 'normal',
        assets: [],
        loans: [],
        sideIncome: 0,
        discount: 1,
        taxExtra: 0,
        rateAdj: 0,
        creditScore: CONFIG.creditBase,
        market: {
          value: { realty: 1, finance: 1, business: 1 },
          income: { realty: 1, finance: 1, business: 1 },
          upkeep: 1
        },
        month: 0,
        rolls: 0,
        pos: 0,
        extraDie: false,
        lastResearch: -99,
        history: [],
        knowledge: [],
        logs: [],
        status: 'playing'
      };
      addLog('info', '你是一名' + p.name + '，税后工资 ' + fmt(netSalary()) +
        '，生活开支 ' + fmt(livingCost()));
      render();
    });
  }

  function startGame() {
    busy = false;
    els.dice.innerHTML = '';
    return chooseProfession();
  }

  function onRoll() {
    if (busy || !state || state.status !== 'playing') return;
    busy = true;
    render();

    rollDice()
      .then(function (r) {
        state.rolls += 1;
        addLog('info', '掷出 ' + r.values.join(' + ') + ' = ' + r.total + ' 步');
        render();
        return move(r.total);
      })
      .then(handleLanding)
      .then(function () {
        render();
        return checkEnd();
      })
      .then(function () {
        if (state.status === 'playing') busy = false;
        render();
      })
      .catch(function (err) {
        console.error(err);
        busy = false;
        render();
      });
  }

  els.rollBtn.addEventListener('click', onRoll);
  els.panel.addEventListener('click', onPanelClick);
  els.tabs.addEventListener('click', onPanelClick);
  els.knowledgeBtn.addEventListener('click', function () {
    if (!state) return;
    showKnowledge();
  });
  els.rulesBtn.addEventListener('click', function () {
    if (!state) return;
    showRules();
  });
  els.restartBtn.addEventListener('click', function () {
    if (!state) return;
    startGame();
  });

  startGame();
})();
