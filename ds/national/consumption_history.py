"""Простая поправка к точечному прогнозу по предшествующим пригодным месяцам."""

from collections import defaultdict, deque
from statistics import median

from ds.national.intervals import FLOOR
from ds.national.operations import positive_number


class ConsumptionHistory:
    def __init__(self, settings):
        self.settings = settings
        self.ratios = defaultdict(lambda: deque(maxlen=settings["months"]))

    def forecast(self, resource, period, prediction, actual, weather, meter_resolution=None):
        if prediction < FLOOR[resource] or (resource == "heat" and weather in {"off", "unknown"}):
            return prediction
        index = int(period[:4]) * 12 + int(period[5:7])
        history = self.ratios[resource]
        if history and history[-1][0] >= index:
            raise ValueError("Прогноз по истории требует строго предшествующих месяцев")
        while history and history[0][0] < index - self.settings["months"]:
            history.popleft()
        corrected = prediction
        if len(history) >= self.settings["min_months"]:
            center = median(value for _, value in history)
            shrinkage = len(history) / (len(history) + self.settings["shrinkage_months"])
            factor = 1 + shrinkage * (center - 1)
            corrected *= min(self.settings["max_factor"], max(self.settings["min_factor"], factor))
        resolution = meter_resolution if positive_number(meter_resolution) else 0
        if actual > resolution:
            history.append((index, actual / prediction))
        return corrected
