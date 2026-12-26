import { type RewardsStatusResponse, rewardsApi, type VoucherGrant } from "#api/rewards-api";
import { audioManager } from "#app/global-audio-manager";
import { globalScene } from "#app/global-scene";
import { VoucherType } from "#enums/voucher-type";
import "./voucher-rewards-modal.css";

const VOUCHER_LABELS: Record<VoucherType, { short: string; full: string }> = {
  [VoucherType.REGULAR]: { short: "普通券", full: "普通扭蛋券 (1抽)" },
  [VoucherType.PLUS]: { short: "高级券", full: "高级扭蛋券 Plus (5抽)" },
  [VoucherType.PREMIUM]: { short: "特级券", full: "特级扭蛋券 Premium (10抽)" },
  [VoucherType.GOLDEN]: { short: "黄金券", full: "黄金扭蛋券 Golden (25抽)" },
};

let activeDialog: HTMLDialogElement | null = null;

function formatGrant(grant: VoucherGrant): string {
  const info = VOUCHER_LABELS[grant.voucherType] ?? VOUCHER_LABELS[VoucherType.REGULAR];
  return `${info.short} ×${grant.count}`;
}

function formatCountdown(nextResetEpoch: number): string {
  const diff = Math.max(0, nextResetEpoch - Math.floor(Date.now() / 1000));
  const h = String(Math.floor(diff / 3600)).padStart(2, "0");
  const m = String(Math.floor((diff % 3600) / 60)).padStart(2, "0");
  const s = String(diff % 60).padStart(2, "0");
  return `${h}:${m}:${s}`;
}

async function applyGrantedVouchers(grant: VoucherGrant, onUpdated?: () => void): Promise<void> {
  const counts = globalScene.gameData.voucherCounts;
  counts[grant.voucherType] = (counts[grant.voucherType] ?? 0) + grant.count;
  onUpdated?.();
  audioManager.playSound("se/item_fanfare");
  await globalScene.gameData.saveSystem();
}

export function hasPendingVoucherRewards(status: RewardsStatusResponse | null): boolean {
  if (!status) {
    return false;
  }
  return !status.checkin.claimedToday || status.tap.claimsToday < status.tap.dailyLimit;
}

export function openVoucherRewardsModal(onUpdated?: () => void): void {
  if (activeDialog) {
    return;
  }

  const dialog = document.createElement("dialog");
  dialog.id = "voucher-rewards-dialog";
  dialog.setAttribute("aria-label", "扭蛋券补给站");
  activeDialog = dialog;

  const abort = new AbortController();
  let status: RewardsStatusResponse | null = null;
  let tapProgress = 0;
  let busy = false;
  let countdownTimer = 0;

  const cleanup = () => {
    window.clearInterval(countdownTimer);
    abort.abort();
    dialog.remove();
    if (activeDialog === dialog) {
      activeDialog = null;
    }
    onUpdated?.();
    globalScene.scene.resume();
  };

  dialog.innerHTML = `
    <div class="vr-shell">
      <div class="vr-header">
        <div>
          <h2 class="vr-title">扭蛋券补给站</h2>
          <div class="vr-sub">每日 7 日连签 + 点击精灵球充能，实时入账并同步云存档</div>
        </div>
        <button type="button" class="vr-close" data-vr-close>关闭 (ESC)</button>
      </div>
      <div class="vr-wallet" data-vr-wallet></div>
      <div class="vr-body">
        <div class="vr-feedback hidden" data-vr-feedback></div>
        <section class="vr-card">
          <div class="vr-card-head">
            <h3>每日连签奖励</h3>
            <span class="vr-badge" data-vr-checkin-badge>加载中...</span>
          </div>
          <div class="vr-days" data-vr-days></div>
          <button type="button" class="vr-btn" data-vr-checkin-btn disabled>加载中...</button>
        </section>
        <section class="vr-card">
          <div class="vr-card-head">
            <h3>点击精灵球充能领券</h3>
            <span class="vr-badge" data-vr-tap-badge>加载中...</span>
          </div>
          <div class="vr-tap-wrap">
            <button type="button" class="vr-orb-btn" data-vr-orb title="点击充能" disabled></button>
            <div class="vr-tap-info">
              <div class="vr-tap-title" data-vr-tap-title>加载中...</div>
              <div class="vr-progress-track"><div class="vr-progress-fill" data-vr-progress></div></div>
              <div class="vr-tap-meta" data-vr-tap-meta></div>
            </div>
          </div>
        </section>
      </div>
    </div>
  `;

  const walletEl = dialog.querySelector<HTMLElement>("[data-vr-wallet]")!;
  const feedbackEl = dialog.querySelector<HTMLElement>("[data-vr-feedback]")!;
  const checkinBadge = dialog.querySelector<HTMLElement>("[data-vr-checkin-badge]")!;
  const daysEl = dialog.querySelector<HTMLElement>("[data-vr-days]")!;
  const checkinBtn = dialog.querySelector<HTMLButtonElement>("[data-vr-checkin-btn]")!;
  const tapBadge = dialog.querySelector<HTMLElement>("[data-vr-tap-badge]")!;
  const orbBtn = dialog.querySelector<HTMLButtonElement>("[data-vr-orb]")!;
  const tapTitle = dialog.querySelector<HTMLElement>("[data-vr-tap-title]")!;
  const progressFill = dialog.querySelector<HTMLElement>("[data-vr-progress]")!;
  const tapMeta = dialog.querySelector<HTMLElement>("[data-vr-tap-meta]")!;
  const closeBtn = dialog.querySelector<HTMLButtonElement>("[data-vr-close]")!;

  const showFeedback = (text: string, isError = false) => {
    feedbackEl.textContent = text;
    feedbackEl.className = `vr-feedback${isError ? " err" : ""}`;
  };

  const renderWallet = () => {
    const vc = globalScene.gameData.voucherCounts;
    const order = [VoucherType.REGULAR, VoucherType.PLUS, VoucherType.PREMIUM, VoucherType.GOLDEN];
    walletEl.innerHTML = order
      .map(
        t => `
          <div class="vr-wallet-item">
            <span>${VOUCHER_LABELS[t].short}</span>
            <span class="vr-wallet-count">${vc[t] ?? 0}</span>
          </div>
        `,
      )
      .join("");
  };

  const renderStatus = () => {
    renderWallet();
    if (!status) {
      checkinBadge.textContent = "未连接后端";
      checkinBtn.textContent = "无法获取签到状态";
      checkinBtn.disabled = true;
      orbBtn.disabled = true;
      return;
    }

    const { checkin, tap, nextResetEpoch } = status;
    const claimedDays = checkin.claimedToday ? checkin.streak : checkin.streak;
    checkinBadge.textContent = checkin.claimedToday
      ? `已连续签到 ${checkin.streak} 天`
      : `今日可签 · 第 ${checkin.nextDay} 天`;
    checkinBadge.className = `vr-badge${checkin.claimedToday ? "" : " ready"}`;

    daysEl.innerHTML = checkin.schedule
      .map(item => {
        const day = item.day ?? 1;
        const isDone = day <= claimedDays;
        const isCurrent = !checkin.claimedToday && day === checkin.nextDay;
        const cls = isDone ? "done" : isCurrent ? "current" : "";
        return `
          <div class="vr-day ${cls}">
            <div class="vr-day-num">第 ${day} 天</div>
            <div class="vr-day-reward">${formatGrant(item)}</div>
            <div class="vr-day-sub">${isDone ? "已领 ✓" : `${item.pulls} 抽`}</div>
          </div>
        `;
      })
      .join("");

    if (checkin.claimedToday) {
      checkinBtn.disabled = true;
      checkinBtn.textContent = `今日已签到 · 距明日刷新 ${formatCountdown(nextResetEpoch)}`;
    } else {
      const todayReward = checkin.schedule[checkin.nextDay - 1];
      checkinBtn.disabled = busy;
      checkinBtn.textContent = `立即签到领取：${formatGrant(todayReward)} (${todayReward.pulls} 抽)`;
    }

    const remaining = Math.max(0, tap.dailyLimit - tap.claimsToday);
    tapBadge.textContent = `今日 ${tap.claimsToday} / ${tap.dailyLimit} 轮`;
    tapBadge.className = `vr-badge${remaining > 0 ? " ready" : ""}`;

    if (remaining <= 0 || !tap.nextReward) {
      orbBtn.disabled = true;
      tapTitle.textContent = "今日 5 轮点击补给已全部领完！";
      progressFill.style.width = "100%";
      tapMeta.textContent = `明日 00:00 (${status.timezone}) 自动重置 · 倒计时 ${formatCountdown(nextResetEpoch)}`;
    } else {
      orbBtn.disabled = busy;
      const pct = Math.min(100, Math.round((tapProgress / tap.tapsPerClaim) * 100));
      progressFill.style.width = `${pct}%`;
      tapTitle.textContent = `连续点击精灵球（或按空格）：${tapProgress} / ${tap.tapsPerClaim}`;
      tapMeta.textContent = `充满即领 ${formatGrant(tap.nextReward)}（${tap.nextReward.pulls} 抽）· 第 5 轮升级送 5 抽高级券`;
    }
  };

  const handleCheckin = async () => {
    if (busy || !status || status.checkin.claimedToday) {
      return;
    }
    busy = true;
    renderStatus();
    const res = await rewardsApi.claimCheckin();
    busy = false;
    if (!res) {
      showFeedback("网络异常，签到失败，请稍后重试", true);
      renderStatus();
      return;
    }
    status = res.status;
    if (res.ok && res.granted) {
      await applyGrantedVouchers(res.granted, onUpdated);
      showFeedback(`签到成功！获得 ${formatGrant(res.granted)}（${res.granted.pulls} 抽）`);
    } else {
      showFeedback(res.error ?? "今日已完成签到", true);
    }
    renderStatus();
  };

  const handleOrbTap = async () => {
    if (busy || !status || status.tap.claimsToday >= status.tap.dailyLimit) {
      return;
    }
    orbBtn.classList.remove("pop");
    void orbBtn.offsetWidth;
    orbBtn.classList.add("pop");
    audioManager.playSound("ui/select");

    tapProgress += 1;
    if (tapProgress < status.tap.tapsPerClaim) {
      renderStatus();
      return;
    }

    busy = true;
    renderStatus();
    const res = await rewardsApi.claimTap();
    busy = false;
    tapProgress = 0;
    if (!res) {
      showFeedback("网络异常，领取失败，请稍后重试", true);
      renderStatus();
      return;
    }
    status = res.status;
    if (res.ok && res.granted) {
      await applyGrantedVouchers(res.granted, onUpdated);
      showFeedback(`充能完成！获得 ${formatGrant(res.granted)}（${res.granted.pulls} 抽）`);
    } else {
      showFeedback(res.error ?? "今日点击补给已达上限", true);
    }
    renderStatus();
  };

  checkinBtn.addEventListener("click", () => void handleCheckin(), { signal: abort.signal });
  orbBtn.addEventListener("click", () => void handleOrbTap(), { signal: abort.signal });
  closeBtn.addEventListener("click", () => dialog.close(), { signal: abort.signal });
  dialog.addEventListener(
    "click",
    ev => {
      if (ev.target === dialog) {
        dialog.close();
      }
    },
    { signal: abort.signal },
  );
  dialog.addEventListener(
    "keydown",
    ev => {
      ev.stopPropagation();
      if (ev.key === "Escape") {
        ev.preventDefault();
        dialog.close();
      } else if (ev.key === " " && document.activeElement !== checkinBtn && document.activeElement !== closeBtn) {
        ev.preventDefault();
        void handleOrbTap();
      }
    },
    { signal: abort.signal },
  );
  dialog.addEventListener("close", cleanup, { once: true });

  document.body.append(dialog);
  dialog.showModal();
  globalScene.input.keyboard?.resetKeys();
  globalScene.scene.pause();

  renderWallet();
  countdownTimer = window.setInterval(() => {
    if (status) {
      renderStatus();
    }
  }, 1000);

  void rewardsApi.getStatus().then(res => {
    if (abort.signal.aborted) {
      return;
    }
    status = res;
    if (!res) {
      showFeedback("无法连接补给服务器，请确认已登录并稍后重试", true);
    }
    renderStatus();
  });
}
