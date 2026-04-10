import random

gas_base = 400
water_base = 15

def get_data():
    global gas_base, water_base

    # Smooth variation
    gas_base += random.randint(-20, 30)
    water_base += random.randint(-1, 1)

    gas_base = max(100, min(gas_base, 900))
    water_base = max(0, min(water_base, 20))

    return {
        "gas1": gas_base + random.randint(-10, 20),
        "gas2": gas_base + random.randint(-15, 25),
        "water": water_base,
        "tilt": 1 if random.random() < 0.1 else 0
    }