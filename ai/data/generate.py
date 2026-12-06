"""Sinh dữ liệu giả lập có nhãn, theo docs/phase2/ai.md mục 3.

Ghi accounts.csv, transactions.csv đúng định dạng mục 3.1. Cùng tham số thì ra đúng cùng file:
mọi số ngẫu nhiên lấy từ một numpy Generator có seed, id sinh bằng uuid5, mốc bắt đầu cố định.
Không lặp trên set hay dict khóa chuỗi khi thứ tự ảnh hưởng kết quả, vì thứ tự đó đổi theo
PYTHONHASHSEED. Trạng thái giữ theo chỉ số tài khoản (int), id chỉ sinh lúc ghi file.

Cách sinh:
1. Tạo tài khoản và quan hệ (người quen, cửa hàng quen, chủ lao động...).
2. Lên lịch giao dịch bình thường (mục 3.2) và mẫu bất thường (mục 3.3), rải đều cả khoảng.
3. Mô phỏng theo thời gian. Số dư tính tuần tự: thiếu tiền thì giao dịch failed. Số tiền của
   các mẫu bất thường tính lúc mô phỏng, vì phụ thuộc số dư và trung bình 30 ngày lúc đó.

Ba loại luật không bắt được (ODD_HOUR_LARGE, MULE_FAN_IN, SUBTLE_COMBO) được giới hạn để mọi
chỉ số nằm dưới ngưỡng của rules.py, tính đúng như features.py.

Chạy (trong thư mục ai/):
  python data/generate.py --seed 42 --accounts 1000 --days 60 --out data/out
"""

from __future__ import annotations

import argparse
import csv
import sys
import uuid
from bisect import bisect_left
from collections import Counter
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from features import format_utc  # noqa: E402
from rules import DEFAULT_CONFIG  # noqa: E402

VN_TZ = ZoneInfo("Asia/Ho_Chi_Minh")
# 0 giờ ngày 1/9/2026 giờ Việt Nam. Thời điểm trong script là số micro giây tính từ mốc này.
START = datetime(2026, 9, 1, tzinfo=VN_TZ)
NAMESPACE = uuid.UUID("b83fd104-5f6c-41af-983b-b5a11049b5dd")

SECOND = 1_000_000
MINUTE = 60 * SECOND
HOUR = 60 * MINUTE
DAY = 24 * HOUR
WINDOW_30D = 720 * HOUR
WINDOW_5M = 5 * MINUTE

# Tỷ lệ hồ sơ, phần còn lại là salaried. Mỗi hồ sơ có ít nhất một tài khoản.
PROFILE_SHARES = {"employer": 0.02, "merchant": 0.08, "mule": 0.03, "student": 0.17}

# Trọng số giờ giao dịch theo giờ Việt Nam: dày từ 8 giờ đến 22 giờ, rất ít từ 0 giờ đến 5 giờ
HOUR_WEIGHTS = np.array([0.05] * 5 + [0.3] + [1.0] * 2 + [3.0] * 14 + [1.5, 0.6])
HOUR_P = HOUR_WEIGHTS / HOUR_WEIGHTS.sum()

# Phần của từng loại trong tổng số giao dịch bất thường, kèm số giao dịch trung bình mỗi mẫu
ANOMALY_SHARES = {
    "LARGE_SPIKE": (0.12, 1),
    "VELOCITY_BURST": (0.16, 10.5),
    "NEW_PAYEE_LARGE": (0.12, 1),
    "ACCOUNT_DRAIN": (0.12, 1),
    "ODD_HOUR_LARGE": (0.16, 1),
    "MULE_FAN_IN": (0.16, 10),
    "SUBTLE_COMBO": (0.16, 1),
}

# Giới hạn để giao dịch không trúng luật, chừa khoảng cách 5% dưới ngưỡng của rules.py
RATIO_SAFE = 0.95 * DEFAULT_CONFIG.large_amount_ratio
MIN_HISTORY = DEFAULT_CONFIG.large_amount_min_history
VELOCITY_MAX = DEFAULT_CONFIG.velocity_max_count
NEW_PAYEE_SAFE = int(DEFAULT_CONFIG.new_payee_min_amount * 95 / 100)
DRAIN_SAFE = DEFAULT_CONFIG.drain_ratio - 0.02
NEW_PAYEE_MIN = int(DEFAULT_CONFIG.new_payee_min_amount)
DRAIN_MIN = int(DEFAULT_CONFIG.drain_min_amount)

ACCOUNT_COLUMNS = ("account_id", "account_number", "profile", "opened_at", "opening_balance")
TRANSACTION_COLUMNS = (
    "transaction_id",
    "from_account_id",
    "to_account_id",
    "amount",
    "created_at",
    "status",
    "failure_reason",
    "balance_after_from",
    "balance_after_to",
    "label",
    "anomaly_type",
    "anomaly_group_id",
)


@dataclass(slots=True)
class Account:
    profile: str
    opened_at: int
    opening_balance: int
    balance: int = 0
    # Mốc các lần chuyển đi, cả completed lẫn failed, cho tx_count_*
    out_times: list[int] = field(default_factory=list)
    # Mốc và tổng cộng dồn số tiền các lần chuyển đi completed, cho amount_to_avg30
    done_times: list[int] = field(default_factory=list)
    done_prefix: list[int] = field(default_factory=lambda: [0])
    # Người đã nhận completed từ tài khoản này. Danh sách giữ thứ tự để chọn ngẫu nhiên.
    payees: set[int] = field(default_factory=set)
    payee_list: list[int] = field(default_factory=list)

    def count_out(self, t: int, window: int) -> int:
        return bisect_left(self.out_times, t) - bisect_left(self.out_times, t - window)

    def history(self, t: int) -> tuple[int, int]:
        """Số lần và tổng số tiền chuyển đi completed trong [t − 720 giờ, t)."""
        i = bisect_left(self.done_times, t - WINDOW_30D)
        j = bisect_left(self.done_times, t)
        return j - i, self.done_prefix[j] - self.done_prefix[i]


@dataclass(order=True)
class Event:
    t: int
    seq: int
    kind: str = field(compare=False)
    data: tuple = field(compare=False)


@dataclass
class Summary:
    transactions: int
    failed: int
    anomalies: Counter[str]
    dropped: Counter[str]


class Generator:
    def __init__(self, seed: int, n_accounts: int, n_days: int, anomaly_rate: float) -> None:
        if n_accounts < 10:
            raise ValueError("Cần ít nhất 10 tài khoản")
        if n_days < 7:
            raise ValueError("Cần ít nhất 7 ngày")
        self.seed = seed
        self.n_days = n_days
        self.anomaly_rate = anomaly_rate
        self.rng = np.random.default_rng(seed)
        self.events: list[Event] = []
        self.rows: list[tuple] = []
        self.dropped: Counter[str] = Counter()
        self.next_group = 1
        self._create_accounts(n_accounts)

    # ---------- Tài khoản và quan hệ ----------

    def _create_accounts(self, n: int) -> None:
        counts = {name: max(1, round(share * n)) for name, share in PROFILE_SHARES.items()}
        counts["salaried"] = n - sum(counts.values())
        profiles = [name for name, k in counts.items() for _ in range(k)]
        profiles = [profiles[i] for i in self.rng.permutation(n)]

        self.accounts: list[Account] = []
        for profile in profiles:
            # Mule là tài khoản mới mở. Có cả tài khoản bình thường mới mở để tuổi không tự lộ.
            age_days = self.rng.uniform(3, 90) if profile == "mule" else self.rng.uniform(5, 2000)
            opened = -int(age_days * DAY)
            self.accounts.append(Account(profile, opened, 0))

        self.pool = {
            name: [i for i, a in enumerate(self.accounts) if a.profile == name]
            for name in ("salaried", "student", "merchant", "employer", "mule")
        }
        self.people = self.pool["salaried"] + self.pool["student"]
        self.non_mule = [i for i, a in enumerate(self.accounts) if a.profile != "mule"]

        rng = self.rng
        self.salary: dict[int, int] = {}
        self.employees: dict[int, list[int]] = {e: [] for e in self.pool["employer"]}
        for i in self.pool["salaried"]:
            self.salary[i] = self._round(rng.lognormal(np.log(15e6), 0.4), 100_000, 5e6, 80e6)
            self.employees[self._pick(self.pool["employer"])].append(i)

        for i, a in enumerate(self.accounts):
            if a.profile == "salaried":
                opening = self._round(rng.lognormal(np.log(10e6), 0.8), 1000, 5e5, 2e8)
            elif a.profile == "student":
                opening = self._round(rng.lognormal(np.log(1.5e6), 0.6), 1000, 1e5, 2e7)
            elif a.profile == "merchant":
                opening = self._round(rng.lognormal(np.log(80e6), 0.6), 1000, 1e7, 1e9)
            elif a.profile == "employer":
                payroll = sum(self.salary[e] for e in self.employees[i])
                opening = 4 * payroll + 500_000_000
            else:
                opening = self._round(rng.lognormal(np.log(3e5), 0.5), 1000, 5e4, 2e6)
            a.opening_balance = a.balance = opening

    # ---------- Lịch giao dịch bình thường (mục 3.2) ----------

    def _schedule_normal(self) -> None:
        rng, days = self.rng, self.n_days
        merchants = self.pool["merchant"]
        day_of_month = [(START + timedelta(days=d)).day for d in range(days)]

        def monthly(dom: int) -> list[int]:
            return [d for d in range(days) if day_of_month[d] == dom]

        for e in self.pool["employer"]:
            # Chi lương hàng loạt: cố ý trúng HIGH_VELOCITY
            payday = int(rng.integers(1, 29))
            for d in monthly(payday):
                t = d * DAY + 9 * HOUR + int(rng.integers(HOUR))
                for i in [self.employees[e][k] for k in rng.permutation(len(self.employees[e]))]:
                    t += int(rng.integers(1 * SECOND, 15 * SECOND))
                    self._fixed(t, e, i, self.salary[i])
            # Trả nhà cung cấp lớn: lần đầu với mỗi nhà cung cấp trúng NEW_PAYEE_LARGE
            suppliers = self._sample(merchants, int(rng.integers(2, 6)))
            for t in self._times(rng.poisson(0.1 * days)):
                amount = self._round(rng.lognormal(np.log(20e6), 0.5), 100_000, 1e6, 3e8)
                self._fixed(t, e, self._pick(suppliers), amount)

        for i in self.pool["salaried"]:
            # Hóa đơn cố định đầu tháng
            for _ in range(int(rng.integers(2, 4))):
                merchant = self._pick(merchants)
                amount = self._round(rng.lognormal(np.log(800e3), 0.6), 1000, 1e5, 5e6)
                for d in monthly(int(rng.integers(1, 6))):
                    self._fixed(self._time_on(d), i, merchant, amount)
            favorites = self._sample(merchants, int(rng.integers(3, 9)))
            for t in self._times(rng.poisson(0.6 * days)):
                shop = self._pick(favorites) if rng.random() < 0.9 else self._pick(merchants)
                amount = self._round(rng.lognormal(np.log(150e3), 0.9), 1000, 1e4, 5e6)
                self._fixed(t, i, shop, amount)
            contacts = self._sample([p for p in self.people if p != i], int(rng.integers(3, 9)))
            for t in self._times(rng.poisson(0.2 * days)):
                amount = self._round(rng.lognormal(np.log(300e3), 0.8), 1000, 2e4, 1e7)
                self._fixed(t, i, self._pick(contacts), amount)

        for i in self.pool["student"]:
            # Nhận tiền từ 1 đến 2 người thân mỗi tháng
            for relative in self._sample(self.pool["salaried"], int(rng.integers(1, 3))):
                amount = self._round(rng.lognormal(np.log(3e6), 0.3), 100_000, 1e6, 1e7)
                for d in monthly(int(rng.integers(1, 11))):
                    self._fixed(self._time_on(d), relative, i, amount)
            favorites = self._sample(merchants, int(rng.integers(2, 6)))
            for t in self._times(rng.poisson(0.6 * days)):
                shop = self._pick(favorites) if rng.random() < 0.8 else self._pick(merchants)
                amount = self._round(rng.lognormal(np.log(50e3), 0.7), 1000, 5e3, 2e6)
                self._fixed(t, i, shop, amount)
            friends = self._sample([p for p in self.people if p != i], int(rng.integers(2, 6)))
            for t in self._times(rng.poisson(0.1 * days)):
                amount = self._round(rng.lognormal(np.log(100e3), 0.6), 1000, 1e4, 2e6)
                self._fixed(t, i, self._pick(friends), amount)

        for i in merchants:
            others = [m for m in merchants if m != i] or self.pool["salaried"]
            suppliers = self._sample(others, int(rng.integers(1, 4)))
            for t in self._times(rng.poisson(0.3 * days)):
                amount = self._round(rng.lognormal(np.log(1.5e6), 0.6), 1000, 1e5, 2e7)
                self._fixed(t, i, self._pick(suppliers), amount)
            # Thỉnh thoảng chuyển khoản lớn sang tài khoản quen: cố ý trúng LARGE_AMOUNT
            owner = self._pick(self.pool["salaried"])
            for t in self._times(rng.poisson(0.05 * days)):
                target = self._round(rng.lognormal(np.log(60e6), 0.5), 1_000_000, 1e7, 5e8)
                self._push(t, "merchant_large", (i, owner, target))

    # ---------- Lịch mẫu bất thường (mục 3.3) ----------

    def _schedule_anomalies(self) -> None:
        rng = self.rng
        target = self.anomaly_rate / (1 - self.anomaly_rate) * len(self.events)
        for kind, (share, size) in ANOMALY_SHARES.items():
            n = max(1, round(share * target / size))
            # Rải đều: mỗi mẫu một khoảng thời gian bằng nhau, vị trí ngẫu nhiên trong khoảng
            span = self.n_days - 3 if kind == "MULE_FAN_IN" else self.n_days
            for j in range(n):
                day = int((j + rng.random()) / n * span)
                group = f"G{self.next_group:05d}"
                self.next_group += 1
                if kind == "VELOCITY_BURST":
                    self._schedule_burst(day, group)
                elif kind == "MULE_FAN_IN":
                    self._schedule_mule(day, group, j)
                elif kind == "ODD_HOUR_LARGE":
                    self._push(day * DAY + int(rng.integers(5 * HOUR)), kind, (group,))
                elif kind == "SUBTLE_COMBO":
                    hour = int(rng.choice([6, 7, 22, 23]))
                    self._push(day * DAY + hour * HOUR + int(rng.integers(HOUR)), kind, (group,))
                else:
                    self._push(self._time_on(day), kind, (group,))

    def _schedule_burst(self, day: int, group: str) -> None:
        """6 đến 15 lệnh trong vài phút. Số dư không đủ thì có lệnh failed."""
        rng = self.rng
        sender = self._pick(self.people)
        size = int(rng.integers(6, 16))
        start = self._time_on(day)
        offsets = np.sort(rng.integers(0, int(rng.integers(90, 241)) * SECOND, size))
        for offset in offsets:
            recipient = self._other(sender)
            amount = self._round(rng.lognormal(np.log(300e3), 0.6), 1000, 2e4, 3e6)
            self._fixed(start + int(offset), sender, recipient, amount, ("VELOCITY_BURST", group))

    def _schedule_mule(self, day: int, group: str, j: int) -> None:
        """5 đến 10 người gửi khác nhau trong 24 giờ, rồi 2 đến 3 lệnh chuyển đi gần hết."""
        rng = self.rng
        mules = self.pool["mule"]
        mule = mules[j % len(mules)]
        start = self._time_on(day)
        senders: list[int] = []
        span = int(rng.integers(3 * HOUR, 20 * HOUR))
        incoming = np.sort(rng.integers(0, span, int(rng.integers(5, 11))))
        for offset in incoming:
            self._push(start + int(offset), "mule_in", (mule, group, senders))
        t = start + int(incoming[-1]) + int(rng.integers(30 * MINUTE, 4 * HOUR))
        for _ in range(int(rng.integers(2, 4))):
            self._push(t, "mule_out", (mule, group))
            t += int(rng.integers(10 * MINUTE, 90 * MINUTE))

    # ---------- Mô phỏng ----------

    def run(self) -> None:
        self._schedule_normal()
        self._schedule_anomalies()
        self.events.sort()
        for event in self.events:
            getattr(self, f"_on_{event.kind.lower()}")(event.t, *event.data)

    def _on_fixed(self, t: int, s: int, r: int, amount: int, anomaly: tuple | None) -> None:
        self._transfer(t, s, r, amount, anomaly)

    def _on_merchant_large(self, t: int, s: int, r: int, target: int) -> None:
        amount = min(target, int(self.accounts[s].balance * 0.6))
        if amount >= 1_000_000:
            self._transfer(t, s, r, amount, None)

    def _on_large_spike(self, t: int, group: str) -> None:
        """Gấp 10 đến 50 lần trung bình 30 ngày, gửi người quen để chỉ trúng LARGE_AMOUNT."""
        for s in self._candidates(self.people):
            a = self.accounts[s]
            n, total = a.history(t)
            if n < MIN_HISTORY:
                continue
            amount = int(total / n * self.rng.uniform(10.5, 50))
            if amount <= DRAIN_SAFE * a.balance:
                recipient = a.payee_list[int(self.rng.integers(len(a.payee_list)))]
                self._transfer(t, s, recipient, amount, ("LARGE_SPIKE", group))
                return
        self.dropped["LARGE_SPIKE"] += 1

    def _on_new_payee_large(self, t: int, group: str) -> None:
        amount = self._round(self.rng.lognormal(np.log(35e6), 0.4), 100_000, NEW_PAYEE_MIN, 2e8)
        for s in self._candidates(self.pool["salaried"] + self.pool["merchant"]):
            if amount <= DRAIN_SAFE * self.accounts[s].balance:
                recipient = self._other(s, new_payee=True)
                self._transfer(t, s, recipient, amount, ("NEW_PAYEE_LARGE", group))
                return
        self.dropped["NEW_PAYEE_LARGE"] += 1

    def _on_account_drain(self, t: int, group: str) -> None:
        """Chuyển đi hơn 90% số dư, số tiền từ D_min trở lên."""
        for s in self._candidates(self.people):
            amount = int(self.accounts[s].balance * self.rng.uniform(0.91, 0.99))
            if amount >= DRAIN_MIN:
                self._transfer(t, s, self._other(s), amount, ("ACCOUNT_DRAIN", group))
                return
        self.dropped["ACCOUNT_DRAIN"] += 1

    def _on_odd_hour_large(self, t: int, group: str) -> None:
        """Từ 0 giờ đến 5 giờ, gấp 3 đến 8 lần trung bình, dưới mọi ngưỡng luật."""
        for s in self._candidates(self.pool["salaried"]):
            a = self.accounts[s]
            n, total = a.history(t)
            if n < MIN_HISTORY:
                continue
            if self.rng.random() < 0.5:
                recipient = a.payee_list[int(self.rng.integers(len(a.payee_list)))]
            else:
                recipient = self._other(s, new_payee=True)
            amount = min(int(total / n * self.rng.uniform(3, 8)), self._safe_cap(t, s, recipient))
            if amount >= 1_000_000:
                self._transfer(t, s, recipient, amount, ("ODD_HOUR_LARGE", group))
                return
        self.dropped["ODD_HOUR_LARGE"] += 1

    def _on_subtle_combo(self, t: int, group: str) -> None:
        """Gấp 4 đến 6 lần trung bình, người nhận mới, giờ hơi lệch, rút phần lớn số dư.

        Mỗi chỉ số dưới ngưỡng luật. Ưu tiên tài khoản mà giao dịch rút từ 30% số dư trở lên;
        không có thì lấy tài khoản có tỷ lệ rút cao nhất trong số đã xét.
        """
        best: tuple[float, int, int, int] | None = None
        for k, s in enumerate(self._candidates(self.people)):
            if k >= 300:
                break
            a = self.accounts[s]
            n, total = a.history(t)
            if n < MIN_HISTORY:
                continue
            avg = total / n
            recipient = self._other(s, new_payee=True)
            amount = min(int(avg * self.rng.uniform(4, 6)), self._safe_cap(t, s, recipient))
            if amount < 3 * avg:
                continue
            drain = amount / a.balance
            if best is None or drain > best[0]:
                best = (drain, s, recipient, amount)
            if drain >= 0.3:
                break
        if best is None:
            self.dropped["SUBTLE_COMBO"] += 1
            return
        _, s, recipient, amount = best
        self._transfer(t, s, recipient, amount, ("SUBTLE_COMBO", group))

    def _on_mule_in(self, t: int, mule: int, group: str, senders: list[int]) -> None:
        """Một lần nhận của mule, mỗi lần từ một người gửi khác. Người gửi không trúng luật."""
        target = self._round(self.rng.lognormal(np.log(1.5e6), 0.5), 1000, 3e5, 5e6)
        for s in self._candidates(self.people):
            if s in senders:
                continue
            amount = min(target, self._safe_cap(t, s, mule))
            if amount >= 200_000:
                senders.append(s)
                self._transfer(t, s, mule, amount, ("MULE_FAN_IN", group))
                return
        self.dropped["MULE_FAN_IN"] += 1

    def _on_mule_out(self, t: int, mule: int, group: str) -> None:
        """Mỗi lệnh dưới 90% số dư lúc đó, 2 đến 3 lệnh nên tổng vẫn gần hết (ai.md mục 3.3)."""
        recipient = self._other(mule, new_payee=True)
        balance = self.accounts[mule].balance
        amount = min(
            int(balance * self.rng.uniform(0.75, DRAIN_SAFE)), self._safe_cap(t, mule, recipient)
        )
        if amount >= 10_000:
            self._transfer(t, mule, recipient, amount, ("MULE_FAN_IN", group))

    def _transfer(self, t: int, s: int, r: int, amount: int, anomaly: tuple | None) -> None:
        sender, recipient = self.accounts[s], self.accounts[r]
        sender.out_times.append(t)
        if amount > sender.balance:
            self.rows.append((t, s, r, amount, "failed", None, None, anomaly))
            return
        sender.balance -= amount
        recipient.balance += amount
        sender.done_times.append(t)
        sender.done_prefix.append(sender.done_prefix[-1] + amount)
        if r not in sender.payees:
            sender.payees.add(r)
            sender.payee_list.append(r)
        self.rows.append((t, s, r, amount, "completed", sender.balance, recipient.balance, anomaly))

    def _safe_cap(self, t: int, s: int, r: int) -> int:
        """Số tiền lớn nhất để giao dịch s → r tại t không trúng luật nào. 0 nếu không có."""
        a = self.accounts[s]
        if a.count_out(t, WINDOW_5M) >= VELOCITY_MAX:
            return 0
        cap = DRAIN_SAFE * a.balance
        n, total = a.history(t)
        if n >= MIN_HISTORY:
            cap = min(cap, RATIO_SAFE * total / n)
        if r not in a.payees:
            cap = min(cap, NEW_PAYEE_SAFE)
        return int(cap)

    # ---------- Tiện ích ----------

    def _push(self, t: int, kind: str, data: tuple) -> None:
        self.events.append(Event(t, len(self.events), kind, data))

    def _fixed(self, t: int, s: int, r: int, amount: int, anomaly: tuple | None = None) -> None:
        self._push(t, "fixed", (s, r, amount, anomaly))

    def _time_on(self, day: int) -> int:
        """Một thời điểm trong ngày, giờ theo phân bố ngày đêm."""
        hour = int(self.rng.choice(24, p=HOUR_P))
        return day * DAY + hour * HOUR + int(self.rng.integers(HOUR))

    def _times(self, k: int) -> list[int]:
        """k thời điểm rải trong cả khoảng, giờ theo phân bố ngày đêm."""
        days = self.rng.integers(0, self.n_days, k)
        hours = self.rng.choice(24, size=k, p=HOUR_P)
        offsets = self.rng.integers(0, HOUR, k)
        return [int(d * DAY + h * HOUR + o) for d, h, o in zip(days, hours, offsets, strict=True)]

    def _pick(self, items: list[int]) -> int:
        return items[int(self.rng.integers(len(items)))]

    def _sample(self, items: list[int], k: int) -> list[int]:
        return [items[i] for i in self.rng.choice(len(items), min(k, len(items)), replace=False)]

    def _candidates(self, items: list[int]) -> list[int]:
        return [items[i] for i in self.rng.permutation(len(items))]

    def _other(self, s: int, new_payee: bool = False) -> int:
        """Một tài khoản không phải mule, khác s. new_payee thì s chưa từng chuyển cho."""
        payees = self.accounts[s].payees
        while True:
            r = self._pick(self.non_mule)
            if r != s and not (new_payee and r in payees):
                return r

    def _round(self, value: float, step: int, lo: float, hi: float) -> int:
        """Làm tròn tới bội của step, kẹp trong [lo, hi]."""
        return int(round(min(max(value, lo), hi) / step) * step)

    # ---------- Ghi file ----------

    def write(self, out: Path) -> Summary:
        out.mkdir(parents=True, exist_ok=True)
        ids = [
            str(uuid.uuid5(NAMESPACE, f"{self.seed}/account/{i}"))
            for i in range(len(self.accounts))
        ]
        with (out / "accounts.csv").open("w", newline="", encoding="utf-8") as f:
            writer = csv.writer(f, lineterminator="\n")
            writer.writerow(ACCOUNT_COLUMNS)
            for i, a in enumerate(self.accounts):
                writer.writerow(
                    [
                        ids[i],
                        f"8{i + 1:011d}",
                        a.profile,
                        _iso(a.opened_at),
                        _money(a.opening_balance),
                    ]
                )

        anomalies: Counter[str] = Counter()
        with (out / "transactions.csv").open("w", newline="", encoding="utf-8") as f:
            writer = csv.writer(f, lineterminator="\n")
            writer.writerow(TRANSACTION_COLUMNS)
            for k, (t, s, r, amount, status, after_from, after_to, anomaly) in enumerate(self.rows):
                anomaly_type, group = anomaly or ("", "")
                if anomaly:
                    anomalies[anomaly_type] += 1
                writer.writerow(
                    [
                        str(uuid.uuid5(NAMESPACE, f"{self.seed}/transaction/{k}")),
                        ids[s],
                        ids[r],
                        _money(amount),
                        _iso(t),
                        status,
                        "INSUFFICIENT_FUNDS" if status == "failed" else "",
                        "" if after_from is None else _money(after_from),
                        "" if after_to is None else _money(after_to),
                        1 if anomaly else 0,
                        anomaly_type,
                        group,
                    ]
                )
        failed = sum(1 for row in self.rows if row[4] == "failed")
        return Summary(len(self.rows), failed, anomalies, self.dropped)


def _iso(t: int) -> str:
    return format_utc(START + timedelta(microseconds=t))


def _money(amount: int) -> str:
    return f"{amount}.00"


def generate(
    out: Path, seed: int = 42, accounts: int = 1000, days: int = 60, anomaly_rate: float = 0.02
) -> Summary:
    generator = Generator(seed, accounts, days, anomaly_rate)
    generator.run()
    return generator.write(out)


def main() -> None:
    parser = argparse.ArgumentParser(description="Sinh dữ liệu giả lập có nhãn (ai.md mục 3)")
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--accounts", type=int, default=1000)
    parser.add_argument("--days", type=int, default=60)
    parser.add_argument("--anomaly-rate", type=float, default=0.02)
    parser.add_argument("--out", type=Path, default=Path("data/out"))
    args = parser.parse_args()

    summary = generate(args.out, args.seed, args.accounts, args.days, args.anomaly_rate)
    labelled = sum(summary.anomalies.values())
    print(
        f"Đã ghi {args.accounts} tài khoản, {summary.transactions} giao dịch "
        f"({summary.failed} failed) vào {args.out}"
    )
    print(f"Bất thường: {labelled} giao dịch ({labelled / summary.transactions:.2%})")
    for kind in ANOMALY_SHARES:
        dropped = f", bỏ {summary.dropped[kind]} mẫu" if summary.dropped[kind] else ""
        print(f"  {kind}: {summary.anomalies[kind]}{dropped}")


if __name__ == "__main__":
    main()
