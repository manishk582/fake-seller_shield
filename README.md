# Fake Seller Detection (Extension & ML Model)

A browser extension paired with a machine learning model and dataset for identifying potential fake sellers.

## Project Structure

* `manifest.json` — Browser extension configuration and permissions
* `content.js` — Content script for page inspection and data extraction
* `popup.html` & `popup.js` — Extension popup UI and client-side logic
* `train_model.py` — Script to train and export the seller classification model[cite: 1]
* `seller_simplified_dataset.csv` — Dataset used for training and evaluation[cite: 1]
* `model.pkl`, `scaler.pkl`, `features.pkl`, `model.json` — Serialized model artifacts, feature scaler, feature list, and model metadata[cite: 1]

## Setup & Model Training

1. **Clone the repository:**
   ```bash
   git clone [https://github.com/](https://github.com/)<your-username>/<your-repo-name>.git
   cd <your-repo-name>

   python -m venv .venv
# Windows
.venv\Scripts\activate
# macOS/Linux
source .venv/bin/activate

pip install -r requirements.txt

python train_model.py
