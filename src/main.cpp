#include <Arduino.h>
#include <Wire.h>
#include <LiquidCrystal_I2C.h>
#include <DHT.h>
#include <WiFi.h>
#include <HTTPClient.h>

// ================= WiFi + Dashboard Config =================
// For Wokwi simulation: any SSID/password works — Wokwi routes
// traffic through your host machine automatically.
const char* WIFI_SSID     = "Wokwi-GUEST";
const char* WIFI_PASSWORD = "";

// Your PC's local IP (from ipconfig → Wi-Fi IPv4 Address)
// Flask must be running: python app.py
const char* FLASK_URL = "http://172.17.214.85:5000/update";

// ================= LCD Setup =================
LiquidCrystal_I2C lcd(0x27, 16, 2);

// ================= DHT Setup =================
#define DHTPIN 4
#define DHTTYPE DHT22
DHT dht(DHTPIN, DHTTYPE);

// ================= Sensor Pins =================
#define MQ4_PIN       34
#define MQ135_PIN     35
#define MQ136_PIN     32

#define TRIG_PIN      5
#define ECHO_PIN      18

#define TILT_PIN      19

// ================= Output Pins =================
#define BUZZER_PIN    23
#define RED_LED       25
#define GREEN_LED     26

// ================= Thresholds =================
#define GAS_THRESHOLD   2000
#define WATER_THRESHOLD 15
#define TEMP_THRESHOLD  45
#define HUM_THRESHOLD   90

// ================= WiFi Connect =================
void connectWiFi() {
  Serial.print("Connecting to WiFi");
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);

  int attempts = 0;
  while (WiFi.status() != WL_CONNECTED && attempts < 20) {
    delay(500);
    Serial.print(".");
    attempts++;
  }

  if (WiFi.status() == WL_CONNECTED) {
    Serial.println("");
    Serial.print("WiFi connected! IP: ");
    Serial.println(WiFi.localIP());
  } else {
    Serial.println("");
    Serial.println("WiFi failed — continuing with Serial only.");
  }
}

// ================= HTTP POST to Flask =================
void postToFlask(int mq4, int mq135, int mq136, long water,
                 int tilt, float temp, float hum) {
  if (WiFi.status() != WL_CONNECTED) return;

  HTTPClient http;
  http.begin(FLASK_URL);
  http.addHeader("Content-Type", "application/json");

  // Build JSON payload matching Flask /update endpoint
  String payload = "{";
  payload += "\"mq4\":"         + String(mq4)    + ",";
  payload += "\"mq135\":"       + String(mq135)  + ",";
  payload += "\"mq136\":"       + String(mq136)  + ",";
  payload += "\"water\":"       + String(water)  + ",";
  payload += "\"tilt\":"        + String(tilt)   + ",";
  payload += "\"temperature\":" + String(temp, 2) + ",";
  payload += "\"humidity\":"    + String(hum, 2);
  payload += "}";

  int httpCode = http.POST(payload);

  if (httpCode == 200) {
    Serial.println("POST OK → Dashboard updated");
  } else {
    Serial.print("POST failed, code: ");
    Serial.println(httpCode);
  }

  http.end();
}

// ================= Ultrasonic =================
long getDistance() {
  digitalWrite(TRIG_PIN, LOW);
  delayMicroseconds(2);
  digitalWrite(TRIG_PIN, HIGH);
  delayMicroseconds(10);
  digitalWrite(TRIG_PIN, LOW);

  long duration = pulseIn(ECHO_PIN, HIGH, 30000);
  long distance = duration * 0.034 / 2;
  return distance;
}

// ================= Setup =================
void setup() {
  Serial.begin(115200);

  pinMode(TRIG_PIN, OUTPUT);
  pinMode(ECHO_PIN, INPUT);
  pinMode(TILT_PIN, INPUT_PULLUP);
  pinMode(BUZZER_PIN, OUTPUT);
  pinMode(RED_LED, OUTPUT);
  pinMode(GREEN_LED, OUTPUT);

  lcd.init();
  lcd.backlight();
  lcd.setCursor(0, 0);
  lcd.print("Smart Manhole");
  lcd.setCursor(0, 1);
  lcd.print("Initializing...");

  dht.begin();

  // Connect WiFi
  connectWiFi();

  delay(2000);
  lcd.clear();
}

// ================= Main Loop =================
void loop() {
  // ── Sensor Readings ──────────────────────────────────
  int mq4   = analogRead(MQ4_PIN);
  int mq135 = analogRead(MQ135_PIN);
  int mq136 = analogRead(MQ136_PIN);

  long waterLevel = getDistance();

  int tiltState = digitalRead(TILT_PIN);

  float temp = dht.readTemperature();
  float hum  = dht.readHumidity();

  if (isnan(temp) || isnan(hum)) {
    temp = 0;
    hum  = 0;
  }

  // ── Alert Conditions ─────────────────────────────────
  bool gasAlert      = (mq4 > GAS_THRESHOLD || mq135 > GAS_THRESHOLD || mq136 > GAS_THRESHOLD);
  bool overflowAlert = (waterLevel < WATER_THRESHOLD);
  bool tiltAlert     = (tiltState == LOW);
  bool envAlert      = (temp > TEMP_THRESHOLD || hum > HUM_THRESHOLD);

  int tiltVal = tiltAlert ? 1 : 0;

  // ── Serial Output (for Wokwi Serial Monitor) ─────────
  Serial.print("MQ4:");    Serial.print(mq4);
  Serial.print(",MQ135:"); Serial.print(mq135);
  Serial.print(",MQ136:"); Serial.print(mq136);
  Serial.print(",Water:"); Serial.print(waterLevel);
  Serial.print(",Tilt:");  Serial.print(tiltAlert ? "TAMPER" : "SAFE");
  Serial.print(",Temp:");  Serial.print(temp);
  Serial.print(",Hum:");   Serial.println(hum);

  // ── HTTP POST → Flask Dashboard ──────────────────────
  postToFlask(mq4, mq135, mq136, waterLevel, tiltVal, temp, hum);

  // ── LCD + Alert Logic (Priority-based) ───────────────
  lcd.clear();

  if (overflowAlert) {
    digitalWrite(RED_LED,    HIGH);
    digitalWrite(GREEN_LED,  LOW);
    digitalWrite(BUZZER_PIN, HIGH);
    lcd.setCursor(0, 0); lcd.print("OVERFLOW ALERT");
    lcd.setCursor(0, 1); lcd.print("Water:"); lcd.print(waterLevel); lcd.print("cm");
  }
  else if (gasAlert) {
    digitalWrite(RED_LED,    HIGH);
    digitalWrite(GREEN_LED,  LOW);
    digitalWrite(BUZZER_PIN, HIGH);
    lcd.setCursor(0, 0); lcd.print("GAS ALERT");
    lcd.setCursor(0, 1); lcd.print("MQ4:"); lcd.print(mq4);
  }
  else if (tiltAlert) {
    digitalWrite(RED_LED,    HIGH);
    digitalWrite(GREEN_LED,  LOW);
    digitalWrite(BUZZER_PIN, HIGH);
    lcd.setCursor(0, 0); lcd.print("TAMPER ALERT");
    lcd.setCursor(0, 1); lcd.print("Cover Moved");
  }
  else if (envAlert) {
    digitalWrite(RED_LED,    HIGH);
    digitalWrite(GREEN_LED,  LOW);
    digitalWrite(BUZZER_PIN, LOW);
    lcd.setCursor(0, 0); lcd.print("ENV WARNING");
    lcd.setCursor(0, 1); lcd.print(temp); lcd.print("C "); lcd.print(hum); lcd.print("%");
  }
  else {
    digitalWrite(RED_LED,    LOW);
    digitalWrite(GREEN_LED,  HIGH);
    digitalWrite(BUZZER_PIN, LOW);
    lcd.setCursor(0, 0); lcd.print("SYSTEM SAFE");
    lcd.setCursor(0, 1); lcd.print(temp); lcd.print("C "); lcd.print(hum); lcd.print("%");
  }

  delay(1000);
}