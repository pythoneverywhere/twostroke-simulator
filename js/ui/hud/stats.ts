import { isExhaustOpen, isTransferOpen } from "../../app/geometry/section-geometry.js";
import { REG } from "../../engine-core/registry.ts";
import { CHAMBER_RATIO_AVG_WINDOW_MS, engine } from "../../engine-core/two-stroke/engine-state.ts";
import { rpmValueLabel } from "../../app/core.js";
import { clamp01 } from "../../engine-core/two-stroke/engine-geometry.ts";
import { getThrottle } from "../../engine-core/two-stroke/controls.ts";
import { AFR_STOICH, gasModel, getEngineDimensions } from "../../engine-core/two-stroke/gas-model.js";
import { describeDrivetrain, drivetrain, drivetrainSpec, getGearLabel, getTotalDriveRatio } from "../../engine-core/two-stroke/drivetrain.js";
import { engineThermal } from "../../engine-core/two-stroke/thermal.js";
import { exhaustPipe } from "../../engine-core/two-stroke/exhaust-pipe.js";
import { describeEngineCondition, describeThermalCondition, updateThermalReadout } from "../../app/render/thermal-render.js";
import { updateCarbReadout } from "../../app/settings/user-settings.js";
import { updateElectricStarterReadout } from "../../app/ui/physics-ui.js";

REG.updateStats = updateStats;

function currentPhaseName(angleDeg: number) {
  const exOpen = isExhaustOpen(angleDeg);
  const trOpen = isTransferOpen(angleDeg);
  if (exOpen && trOpen) return "Продувка";
  if (exOpen) return angleDeg < 180 ? "Выпуск (свободный выхлоп)" : "Дозарядка / выброс";
  if (gasModel.burn.active) return "Горение";
  if (angleDeg < 180) return "Рабочий ход";
  return "Сжатие";
}

function getAirFuelRatioFromCounts(airCount: number, fuelCount: number) {
  if (fuelCount <= 0) return Infinity;
  return airCount / fuelCount;
}

function getAverageChamberAirFuelRatio(currentTimeMs: number): number | null {
  const minTimeMs = currentTimeMs - CHAMBER_RATIO_AVG_WINDOW_MS;
  while (engine.chamberRatioSamples.length > 0 && engine.chamberRatioSamples[0].timeMs < minTimeMs) {
    engine.chamberRatioSamples.shift();
  }
  if (engine.chamberRatioSamples.length === 0) return null;
  const sum = engine.chamberRatioSamples.reduce((acc, sample) => acc + sample.ratio, 0);
  return sum / engine.chamberRatioSamples.length;
}

function setStatText(id: string, text: string) {
  const el = document.getElementById(id);
  if (el) el.textContent = text;
}

/** Словесная оценка состава заряда по коэффициенту избытка воздуха λ = AFR / 14.7. */
function describeMixture(afr: number) {
  const lambda = afr / AFR_STOICH;
  if (lambda < 0.72) return "очень богатая";
  if (lambda < 0.9) return "богатая";
  if (lambda <= 1.1) return "норма";
  if (lambda <= 1.3) return "бедная";
  return "очень бедная";
}

function updateStats(angleDeg: number) {
  void angleDeg;
  if (rpmValueLabel) rpmValueLabel.textContent = `${Math.round(engine.rpm)}`;
  const rpmBar = document.getElementById("hudRpmBar");
  if (rpmBar) {
    const frac = clamp01(engine.rpm / 15000);
    rpmBar.style.width = `${(frac * 100).toFixed(1)}%`;
    // Красная зона — выше предела выносливости шатуна (зависит от хода поршня).
    rpmBar.classList.toggle("hot", engineThermal.rodLoad > 0.9);
  }
  const powerKw = Math.max(0, gasModel.avgPower) / 1000;
  setStatText("enginePower", `${powerKw.toFixed(1)} кВт (${(powerKw * 1.36).toFixed(1)} л.с.)`);
  const dims = getEngineDimensions();
  setStatText("displacementValue", `${(dims.displacement * 1e6).toFixed(1)} см³ (Ø${(dims.boreM * 1000).toFixed(1)} × ${(dims.strokeM * 1000).toFixed(1)} мм)`);
  setStatText("compressionRatioValue", `${dims.geometricCompressionRatio.toFixed(1)} геом. / ${dims.trappedCompressionRatio.toFixed(1)} эфф.`);
  if (gasModel.initialized && exhaustPipe.initialized) {
    const w = gasModel.portWave;
    const kind = "резонатор";
    setStatText("exhaustPipeValue", engine.rpm > 300
      ? `${kind}; у окна ${(w.min / 1e5).toFixed(2)}…${(w.max / 1e5).toFixed(2)} бар, возврат выброшенного топлива ${Math.round(engine.uiReturnedFuel * 100)}%, потери ${Math.round(engine.uiLostFuel * 100)}%`
      : `${kind}, ${(exhaustPipe.length * 1000).toFixed(0)} мм от фланца`);
  }
  if (gasModel.initialized) {
    setStatText("crankcaseRatioValue", `${gasModel.primaryCompressionRatio.toFixed(2)} (картер в НМТ ${(gasModel.crankcaseMinVolume * 1e6).toFixed(0)} см³)`);
  }
  // Состав реально запертого в цилиндре заряда на момент искры (из термодинамической модели).
  const avgAfr = getAverageChamberAirFuelRatio(performance.now());
  let quality = "-";
  // Единичный пропуск — не повод: на холостом 2Т вспыхивает через цикл («четырёхтактит»).
  // Пропуски показываем только при устойчиво высокой их доле, с теми же порогами, что и «Состояние».
  const cs = gasModel.combustionStats;
  const misLimit = getThrottle() > 0.08 ? 0.12 : 0.88;
  const misfiring = engine.rpm > 300 && cs && cs.misRate > misLimit;
  if (avgAfr !== null && Number.isFinite(avgAfr)) quality = `${avgAfr.toFixed(1)}:1 — ${describeMixture(avgAfr)}${misfiring ? ", пропуски" : ""}`;
  else if (misfiring) quality = "пропуски зажигания";
  setStatText("mixtureQuality", quality);
  const dtNotes = REG.isFullDrivetrainActive() ? describeDrivetrain() : "";
  const cond = describeEngineCondition();
  setStatText("thermalCondition", describeThermalCondition());
  setStatText("engineCondition", dtNotes ? (cond === "исправен" ? dtNotes : `${cond}; ${dtNotes}`) : cond);
  if (REG.isFullDrivetrainActive()) {
    const d = drivetrain;
    setStatText("hudGear", d.shiftTimer > 0 ? `${getGearLabel(d.targetGear)}…` : getGearLabel(d.gear));
    setStatText("hudSpeed", `${(d.v * 3.6).toFixed(0)} км/ч`);
    const ratio = getTotalDriveRatio();
    const wheelRpm = (d.omegaW * 60) / (2 * Math.PI);
    setStatText("transmissionReadout", [
      `Передача: ${getGearLabel(d.gear)}${ratio > 0 ? ` (общее ${ratio.toFixed(2)})` : ""}, рычаг ${Math.round(d.lever * 100)}%`,
      `Сцепление: ${d.locked ? "сцеплено" : "проскальзывает"}, запас ${(d.clutchCap * drivetrainSpec.primary).toFixed(0)} Н·м на валу КПП, диски ${Math.round(d.clutchT - 273.15)} °C, пробуксовка ${(d.slipPower / 1000).toFixed(2)} кВт`,
      `Колесо: ${wheelRpm.toFixed(0)} об/мин, момент ${d.wheelTorque.toFixed(0)} Н·м, тяга ${d.tireForce.toFixed(0)} Н`,
      `Скорость ${(d.v * 3.6).toFixed(1)} км/ч, пройдено ${(d.distanceM / 1000).toFixed(2)} км`
    ].join("\n"));
  }
  updateThermalReadout();
  updateCarbReadout();
  updateElectricStarterReadout();
}

export { currentPhaseName, describeMixture, getAirFuelRatioFromCounts, getAverageChamberAirFuelRatio, setStatText, updateStats };
