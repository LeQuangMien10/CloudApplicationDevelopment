"""Model Isolation Forest và cách lưu, đọc (docs/phase2/ai.md mục 6).

- score = -score_samples(x), chuẩn hóa min-max theo tập huấn luyện rồi kẹp vào [0, 1]. Điểm
  càng cao càng bất thường. Giao dịch lạ hơn mọi dòng huấn luyện có điểm 1.
- Lưu hai file trong một thư mục: model.joblib (forest) và model.json (metadata đọc được).
- Thư mục model chỉ do train.py tạo lúc build image, không nhận file từ bên ngoài: joblib dùng
  pickle, đọc file không tin cậy là chạy code tùy ý.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import joblib
import numpy as np
from sklearn.ensemble import IsolationForest

from features import FEATURE_NAMES

MODEL_FILE = "model.joblib"
METADATA_FILE = "model.json"

# Tham số cố định theo ai.md mục 6
FOREST_PARAMS: dict[str, Any] = {
    "n_estimators": 200,
    "max_samples": 256,
    "contamination": "auto",
    "random_state": 42,
}


@dataclass
class ScoringModel:
    forest: IsolationForest
    raw_min: float
    raw_max: float
    threshold: float
    metadata: dict[str, Any]

    @property
    def version(self) -> str:
        return str(self.metadata["modelVersion"])

    def score(self, x: np.ndarray) -> np.ndarray:
        """Điểm rủi ro 0 đến 1 cho từng dòng, cột theo FEATURE_NAMES."""
        raw = -self.forest.score_samples(x)
        span = self.raw_max - self.raw_min
        return np.clip((raw - self.raw_min) / span, 0.0, 1.0)


def fit_forest(x_train: np.ndarray) -> tuple[IsolationForest, float, float]:
    """Huấn luyện forest, trả kèm khoảng điểm thô trên tập huấn luyện để chuẩn hóa."""
    forest = IsolationForest(**FOREST_PARAMS).fit(x_train)
    raw = -forest.score_samples(x_train)
    raw_min, raw_max = float(raw.min()), float(raw.max())
    if raw_max <= raw_min:
        raise ValueError("Điểm thô trên tập huấn luyện không có độ chênh, dữ liệu bị trùng hết")
    return forest, raw_min, raw_max


def save_model(model: ScoringModel, directory: Path) -> None:
    directory.mkdir(parents=True, exist_ok=True)
    joblib.dump(model.forest, directory / MODEL_FILE)
    metadata = {
        **model.metadata,
        "threshold": model.threshold,
        "scoreNormalization": {"rawMin": model.raw_min, "rawMax": model.raw_max},
    }
    (directory / METADATA_FILE).write_text(
        json.dumps(metadata, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )


def load_model(directory: Path) -> ScoringModel:
    """Đọc model. Danh sách đặc trưng khác FEATURE_NAMES thì báo lỗi, không chấm sai cột."""
    metadata = json.loads((directory / METADATA_FILE).read_text(encoding="utf-8"))
    if tuple(metadata["features"]) != FEATURE_NAMES:
        raise ValueError(
            f"Model {metadata.get('modelVersion')} dùng đặc trưng {metadata['features']}, "
            f"code hiện tại dùng {list(FEATURE_NAMES)}"
        )
    norm = metadata["scoreNormalization"]
    return ScoringModel(
        forest=joblib.load(directory / MODEL_FILE),
        raw_min=float(norm["rawMin"]),
        raw_max=float(norm["rawMax"]),
        threshold=float(metadata["threshold"]),
        metadata=metadata,
    )
