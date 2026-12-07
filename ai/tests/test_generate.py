"""Dữ liệu giả lập của data/generate.py trên một bộ nhỏ (50 tài khoản, 60 ngày)."""

from __future__ import annotations

import csv
import os
import re
import subprocess
import sys
import uuid
from collections import defaultdict
from datetime import timedelta
from decimal import Decimal
from pathlib import Path

import pytest

from data.generate import ACCOUNT_COLUMNS, ANOMALY_SHARES, TRANSACTION_COLUMNS, generate
from features import compute_features, load_accounts, load_transactions, parse_utc
from rules import evaluate_rules

AI_DIR = Path(__file__).resolve().parent.parent
ACCOUNTS, DAYS = 50, 60
MONEY = re.compile(r"^\d+\.\d{2}$")
# Ba loại luật cố định không bắt được (ai.md mục 3.3)
RULE_BLIND = ("ODD_HOUR_LARGE", "MULE_FAN_IN", "SUBTLE_COMBO")
# Loại bất thường và luật phải bắt được nó
RULE_FOR = {
    "LARGE_SPIKE": "LARGE_AMOUNT",
    "NEW_PAYEE_LARGE": "NEW_PAYEE_LARGE",
    "ACCOUNT_DRAIN": "DRAIN_ACCOUNT",
}


@pytest.fixture(scope="module")
def out(tmp_path_factory: pytest.TempPathFactory) -> Path:
    path = tmp_path_factory.mktemp("generated")
    generate(path, seed=42, accounts=ACCOUNTS, days=DAYS)
    return path


@pytest.fixture(scope="module")
def accounts(out: Path) -> list[dict[str, str]]:
    return _read(out / "accounts.csv")


@pytest.fixture(scope="module")
def transactions(out: Path) -> list[dict[str, str]]:
    return _read(out / "transactions.csv")


def _read(path: Path) -> list[dict[str, str]]:
    with path.open(newline="", encoding="utf-8") as f:
        return list(csv.DictReader(f))


def test_same_seed_gives_same_bytes_in_another_process(out: Path, tmp_path: Path) -> None:
    # Tiến trình khác với PYTHONHASHSEED khác: bắt lỗi lặp trên set chuỗi
    env = {**os.environ, "PYTHONHASHSEED": "123", "PYTHONIOENCODING": "utf-8"}
    subprocess.run(
        [sys.executable, "data/generate.py", "--accounts", str(ACCOUNTS), "--out", str(tmp_path)],
        cwd=AI_DIR,
        env=env,
        check=True,
        capture_output=True,
    )
    for name in ("accounts.csv", "transactions.csv"):
        assert (tmp_path / name).read_bytes() == (out / name).read_bytes(), name


def test_other_seed_gives_other_data(out: Path, tmp_path: Path) -> None:
    generate(tmp_path, seed=7, accounts=ACCOUNTS, days=DAYS)
    assert (tmp_path / "transactions.csv").read_bytes() != (out / "transactions.csv").read_bytes()


def test_account_format(out: Path, accounts: list[dict[str, str]]) -> None:
    with (out / "accounts.csv").open(encoding="utf-8") as f:
        assert next(csv.reader(f)) == list(ACCOUNT_COLUMNS)
    assert len(accounts) == ACCOUNTS
    numbers = [a["account_number"] for a in accounts]
    assert all(re.fullmatch(r"\d{12}", n) for n in numbers)
    assert len(set(numbers)) == ACCOUNTS
    assert len({a["account_id"] for a in accounts}) == ACCOUNTS
    for a in accounts:
        uuid.UUID(a["account_id"])
        parse_utc(a["opened_at"])
        assert MONEY.match(a["opening_balance"])
    profiles = {a["profile"] for a in accounts}
    assert profiles == {"salaried", "student", "merchant", "employer", "mule"}


def test_transaction_format(
    out: Path, accounts: list[dict[str, str]], transactions: list[dict[str, str]]
) -> None:
    with (out / "transactions.csv").open(encoding="utf-8") as f:
        assert next(csv.reader(f)) == list(TRANSACTION_COLUMNS)
    opened = {a["account_id"]: parse_utc(a["opened_at"]) for a in accounts}
    ids = [tx["transaction_id"] for tx in transactions]
    assert len(set(ids)) == len(ids)

    previous = None
    for tx in transactions:
        uuid.UUID(tx["transaction_id"])
        assert tx["from_account_id"] in opened and tx["to_account_id"] in opened
        assert tx["from_account_id"] != tx["to_account_id"]
        assert MONEY.match(tx["amount"]) and Decimal(tx["amount"]) > 0
        assert Decimal(tx["amount"]) == Decimal(tx["amount"]).to_integral_value()
        at = parse_utc(tx["created_at"])
        assert at > opened[tx["from_account_id"]]
        assert previous is None or at >= previous, "phải theo created_at tăng dần"
        previous = at

        if tx["status"] == "completed":
            assert tx["failure_reason"] == ""
            assert MONEY.match(tx["balance_after_from"]) and MONEY.match(tx["balance_after_to"])
        else:
            assert tx["status"] == "failed"
            assert tx["failure_reason"] == "INSUFFICIENT_FUNDS"
            assert tx["balance_after_from"] == tx["balance_after_to"] == ""

        if tx["label"] == "0":
            assert tx["anomaly_type"] == tx["anomaly_group_id"] == ""
        else:
            assert tx["label"] == "1"
            assert tx["anomaly_type"] in ANOMALY_SHARES and tx["anomaly_group_id"]

    assert any(tx["status"] == "failed" for tx in transactions)


def test_balances_replay_from_opening_balance(
    accounts: list[dict[str, str]], transactions: list[dict[str, str]]
) -> None:
    balance = {a["account_id"]: Decimal(a["opening_balance"]) for a in accounts}
    for tx in transactions:
        sender, recipient = tx["from_account_id"], tx["to_account_id"]
        amount = Decimal(tx["amount"])
        if tx["status"] == "failed":
            assert balance[sender] < amount, tx["transaction_id"]
            continue
        balance[sender] -= amount
        balance[recipient] += amount
        assert balance[sender] >= 0
        assert Decimal(tx["balance_after_from"]) == balance[sender], tx["transaction_id"]
        assert Decimal(tx["balance_after_to"]) == balance[recipient], tx["transaction_id"]


def test_labels_cover_all_types_and_both_splits(transactions: list[dict[str, str]]) -> None:
    labelled = [tx for tx in transactions if tx["label"] == "1"]
    assert {tx["anomaly_type"] for tx in labelled} == set(ANOMALY_SHARES)
    assert 0.01 <= len(labelled) / len(transactions) <= 0.03

    # Rải đều: tập huấn luyện 45 ngày đầu và tập đánh giá đều có bất thường
    start = parse_utc(transactions[0]["created_at"])
    cut = start + timedelta(days=45)
    assert any(parse_utc(tx["created_at"]) < cut for tx in labelled)
    assert any(parse_utc(tx["created_at"]) >= cut for tx in labelled)

    groups: defaultdict[str, set[str]] = defaultdict(set)
    for tx in labelled:
        groups[tx["anomaly_group_id"]].add(tx["anomaly_type"])
    assert all(len(types) == 1 for types in groups.values()), "mỗi mẫu đúng một loại"


def test_mule_pattern(transactions: list[dict[str, str]]) -> None:
    by_group: defaultdict[str, list[dict[str, str]]] = defaultdict(list)
    for tx in transactions:
        if tx["anomaly_type"] == "MULE_FAN_IN":
            by_group[tx["anomaly_group_id"]].append(tx)
    assert by_group
    for group, txs in by_group.items():
        mule = txs[-1]["from_account_id"]
        incoming = [tx for tx in txs if tx["to_account_id"] == mule]
        outgoing = [tx for tx in txs if tx["from_account_id"] == mule]
        assert len({tx["from_account_id"] for tx in incoming}) >= 5, group
        assert 2 <= len(outgoing) <= 3, group
        span = parse_utc(incoming[-1]["created_at"]) - parse_utc(incoming[0]["created_at"])
        assert span < timedelta(hours=24), group
        # Chuyển đi sau mọi lần nhận
        assert parse_utc(outgoing[0]["created_at"]) > parse_utc(incoming[-1]["created_at"])


def test_rules_catch_only_what_they_should(out: Path) -> None:
    rows = compute_features(
        load_accounts(out / "accounts.csv"), load_transactions(out / "transactions.csv")
    )
    hits = {row.transaction_id: evaluate_rules(row) for row in rows}

    for row in rows:
        if row.anomaly_type in RULE_BLIND:
            assert hits[row.transaction_id] == [], (row.anomaly_type, row.transaction_id)
        elif row.anomaly_type in RULE_FOR:
            assert RULE_FOR[row.anomaly_type] in hits[row.transaction_id], row.transaction_id

    # Dữ liệu bình thường cố ý có trường hợp trúng luật, để đo được cảnh báo sai (mục 3.2)
    assert any(hits[row.transaction_id] for row in rows if row.label == 0)
    # Mỗi mẫu VELOCITY_BURST có giao dịch trúng HIGH_VELOCITY
    bursts: defaultdict[str, bool] = defaultdict(bool)
    for row in rows:
        if row.anomaly_type == "VELOCITY_BURST":
            bursts[row.anomaly_group_id] |= "HIGH_VELOCITY" in hits[row.transaction_id]
    assert bursts and all(bursts.values())
