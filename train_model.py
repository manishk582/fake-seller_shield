import pandas as pd
import joblib
from sklearn.model_selection import train_test_split
from sklearn.ensemble import RandomForestClassifier
from sklearn.preprocessing import MinMaxScaler
import json

# Load dataset
df = pd.read_csv("C:\Users\rjgp1\OneDrive\Desktop\fake-seller-detector.csv")

# Encode
df['fulfillment_fba'] = (df['fulfillment'] == "FBA").astype(int)
df = pd.get_dummies(df, columns=['platform'], drop_first=True)

# ✅ Match exactly what you want in model.json
features = ["review_count","average_rating","discount_percent","suspicious_keywords"]

X = df[features]
y = df['label']

scaler = MinMaxScaler()
X[["review_count","average_rating","discount_percent"]] = scaler.fit_transform(
    X[["review_count","average_rating","discount_percent"]]
)

X_train, X_test, y_train, y_test = train_test_split(X, y, test_size=0.2, random_state=42, stratify=y)

model = RandomForestClassifier(n_estimators=200, random_state=42, class_weight="balanced")
model.fit(X_train, y_train)

# Export simplified model.json
model_data = {
    "features": features,
    "scaler_min": scaler.data_min_.tolist(),
    "scaler_range": scaler.data_range_.tolist()
}
with open("model.json", "w") as f:
    json.dump(model_data, f)

print("✅ model.json exported for Chrome extension")
