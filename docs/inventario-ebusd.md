Lettura di 229 messaggi di "700" senza valore (uno alla volta, solo GET)...
# Inventario ebusd

Generato il 14/11/2026, 17:13:34.

```json
{
  "version": "26.1.26.1",
  "updatecheck": "OK",
  "signal": true,
  "symbolrate": 24,
  "maxsymbolrate": 190,
  "minarbitrationmicros": 3,
  "maxarbitrationmicros": 144,
  "minsymbollatency": 4,
  "maxsymbollatency": 10,
  "qq": 49,
  "reconnects": 0,
  "masters": 4,
  "messages": 700,
  "lastup": 1794672812
}
```

## Catalogo provvisorio a confronto

| Grandezza | Messaggio nel catalogo | Trovato | Valore | Ultimo aggiornamento |
|---|---|---|---|---|
| flowTemp (Mandata attuale) | hmu/FlowTemp | sì | 20  | 14/11/2026, 17:13:00 |
| returnTemp (Ritorno) | hmu/Status01.temp_1 | sì | 20  | 14/11/2026, 17:13:26 |
| flowSetpoint (Mandata nominale (centralina)) | 700/Hc1ActualFlowTempDesired | sì | 21.2934  | 14/11/2026, 17:13:04 |
| flowCorrected (Mandata nominale corretta) | hmu/FlowTempCorrected | **no** | —  |  |
| outdoorTemp (Temperatura esterna (sonda)) | 700/DisplayedOutsideTemp | sì | 10.375  | 14/11/2026, 17:13:04 |
| airInletTemp (Aria in ingresso) | hmu/AirIntakeTemp | sì | 9.25  | 14/11/2026, 17:07:27 |
| compressorModulation (Modulazione compressore) | hmu/CurrentCompressorUtil | sì | 0  | 14/11/2026, 17:13:24 |
| electricPower (Potenza elettrica) | hmu/CurrentConsumedPower | sì | 0  | 14/11/2026, 17:13:06 |
| thermalPower (Potenza termica) | hmu/CurrentYieldPower | sì | 0  | 14/11/2026, 17:13:06 |
| compressorState (Stato pompa di calore) | hmu/State.state | sì | ready  | 14/11/2026, 17:13:28 |
| heaterOn (Resistenza elettrica) | hmu/HeaterState | **no** | —  |  |
| errorCode (Codice errore) | hmu/Currenterror.error | sì | —  | 14/11/2026, 17:13:07 |
| roomTemp (Temperatura ambiente (VRC 700, vicino alla porta)) | 700/Z1RoomTemp | sì | 20.5375  | 14/11/2026, 17:13:07 |
| roomHumidity (Umidità ambiente (VRC 700)) | 700/DisplayedRoomHumidity | **no** | —  |  |
| zone1DayTemp (ZONE 1 temperatura giorno) | 700/Z1DayTemp | sì | 17.5  | 14/11/2026, 17:13:07 |
| zone1NightTemp (ZONE 1 temperatura notte) | 700/Z1NightTemp | sì | 19  | 14/11/2026, 17:13:07 |
| heatCurve (Curva riscaldamento) | 700/Hc1HeatCurve | sì | 0.227518  | 14/11/2026, 17:13:08 |
| minFlowTemp (Mandata minima) | 700/Hc1MinFlowTempDesired | sì | 20  | 14/11/2026, 17:13:08 |
| maxFlowTemp (Mandata massima) | 700/Hc1MaxFlowTempDesired | sì | 35  | 14/11/2026, 17:13:08 |
| outdoorShutdownTemp (Soglia spegnimento esterna (AT)) | 700/Hc1SummerTempLimit | sì | 15  | 14/11/2026, 17:13:08 |
| operatingMode (Modo operativo) | 700/Z1OpMode | sì | day  | 14/11/2026, 17:13:09 |
| autoOffMode (Modo autospegnimento) | 700/Hc1AutoOffMode | sì | eco  | 14/11/2026, 17:13:09 |
| compressorHours (Ore compressore) | hmu/CompressorHours | sì | —  | mai |
| compressorStarts (Avvii compressore) | hmu/CompressorStarts | sì | —  | mai |
| electricEnergyMonth (Energia elettrica riscaldamento, mese in corso) | 700/PrEnergySumHcThisMonth | sì | 0  | 14/11/2026, 17:07:35 |
| electricEnergyTotal (Energia elettrica riscaldamento, totale) | 700/PrEnergySumHc | sì | 8596  | 14/11/2026, 17:07:35 |
| thermalYieldToday (Resa termica del giorno) | hmu/YieldHcDay | sì | 0  | 14/11/2026, 17:07:35 |

## Messaggi (394) per circuito

"Spontaneo" = passivo: ebusd lo decodifica dal traffico tra centralina e pompa di calore, senza leggerlo. "Scrivibile" interessa solo la fase 4.

### 700 (247)

| Messaggio | Spontaneo | Scrivibile | Ultimo aggiornamento | Campi |
|---|---|---|---|---|
| AdaptHeatCurve |  |  | 14/11/2026, 17:11:07 | value=no |
| BankHolidayEndPeriod |  |  | 14/11/2026, 17:11:07 | value=25.06.2020 |
| BankHolidayStartPeriod |  |  | 14/11/2026, 17:11:12 | value=25.06.2020 |
| CcTimer_Friday |  |  | 14/11/2026, 17:11:13 | 0=06:00; 1=22:00; 2=-:-; 3=-:-; 4=-:-; 5=-:- |
| CcTimer_Monday |  |  | 14/11/2026, 17:11:14 | 0=06:00; 1=22:00; 2=-:-; 3=-:-; 4=-:-; 5=-:- |
| CcTimer_Saturday |  |  | 14/11/2026, 17:11:14 | 0=07:30; 1=23:30; 2=-:-; 3=-:-; 4=-:-; 5=-:- |
| CcTimer_Sunday |  |  | 14/11/2026, 17:11:15 | 0=07:30; 1=22:00; 2=-:-; 3=-:-; 4=-:-; 5=-:- |
| CcTimer_Thursday |  |  | 14/11/2026, 17:11:15 | 0=06:00; 1=22:00; 2=-:-; 3=-:-; 4=-:-; 5=-:- |
| CcTimer_Tuesday |  |  | 14/11/2026, 17:11:16 | 0=06:00; 1=22:00; 2=-:-; 3=-:-; 4=-:-; 5=-:- |
| CcTimer_Wednesday |  |  | 14/11/2026, 17:11:16 | 0=06:00; 1=22:00; 2=-:-; 3=-:-; 4=-:-; 5=-:- |
| ContinuosHeating |  |  | 14/11/2026, 17:11:17 | value=-26 |
| Currenterror |  |  | 14/11/2026, 17:11:18 | error=—; error_1=—; error_2=—; error_3=—; error_4=— |
| CylinderChargeHyst |  |  | 14/11/2026, 17:11:18 | value=5 |
| CylinderChargeOffset |  |  | 14/11/2026, 17:11:19 | value=25 |
| Date |  |  | 14/11/2026, 17:11:19 | value=14.11.2026 |
| DisplayedOutsideTemp |  |  | 14/11/2026, 17:13:04 | value=10.375 |
| Errorhistory |  |  | mai | — |
| FrostOverRideTime |  |  | 14/11/2026, 17:11:20 | value=4 |
| GlobalSystemOff |  |  | 14/11/2026, 17:11:21 | value=no |
| Hc1ActualFlowTempDesired |  |  | 14/11/2026, 17:13:04 | value=21.2934 |
| Hc1AutoOffMode |  |  | 14/11/2026, 17:13:09 | value=eco |
| Hc1CircuitType |  |  | 14/11/2026, 17:11:21 | mctype=mixer |
| Hc1ExcessTemp |  |  | 14/11/2026, 17:11:22 | value=0 |
| Hc1FlowTemp |  |  | 14/11/2026, 17:11:22 | value=20 |
| Hc1HeatCurve |  |  | 14/11/2026, 17:13:08 | value=0.227518 |
| Hc1HeatCurveAdaption |  |  | 14/11/2026, 17:13:08 | value=0 |
| Hc1MaxFlowTempDesired |  |  | 14/11/2026, 17:13:08 | value=35 |
| Hc1MinFlowTempDesired |  |  | 14/11/2026, 17:13:08 | value=20 |
| Hc1MixerMovement |  |  | 14/11/2026, 17:11:23 | value=0 |
| Hc1PumpStatus |  |  | 14/11/2026, 17:11:23 | value=1 |
| Hc1RoomTempSwitchOn |  |  | 14/11/2026, 17:11:24 | value=off |
| Hc1Status |  |  | 14/11/2026, 17:11:24 | value=1 |
| Hc1SummerTempLimit |  |  | 14/11/2026, 17:13:08 | value=15 |
| Hc2ActualFlowTempDesired |  |  | 14/11/2026, 17:11:25 | value=0 |
| Hc2AutoOffMode |  |  | 14/11/2026, 17:11:27 | value=eco |
| Hc2CircuitType |  |  | 14/11/2026, 17:11:28 | mctype=mixer |
| Hc2ExcessTemp |  |  | 14/11/2026, 17:11:31 | value=0 |
| Hc2FlowTemp |  |  | 14/11/2026, 17:11:32 | value=20 |
| Hc2HeatCurve |  |  | 14/11/2026, 17:11:32 | value=1.2 |
| Hc2HeatCurveAdaption |  |  | 14/11/2026, 17:11:32 | value=0 |
| Hc2MaxFlowTempDesired |  |  | 14/11/2026, 17:11:33 | value=90 |
| Hc2MinFlowTempDesired |  |  | 14/11/2026, 17:11:34 | value=15 |
| Hc2MixerMovement |  |  | 14/11/2026, 17:11:34 | value=0 |
| Hc2PumpStatus |  |  | 14/11/2026, 17:11:35 | value=0 |
| Hc2RoomTempSwitchOn |  |  | 14/11/2026, 17:11:35 | value=off |
| Hc2Status |  |  | 14/11/2026, 17:11:36 | value=0 |
| Hc2SummerTempLimit |  |  | 14/11/2026, 17:11:36 | value=21 |
| Hc3ActualFlowTempDesired |  |  | 14/11/2026, 17:11:37 | value=0 |
| Hc3AutoOffMode |  |  | 14/11/2026, 17:11:37 | value=eco |
| Hc3CircuitType |  |  | 14/11/2026, 17:11:38 | mctype=mixer |
| Hc3ExcessTemp |  |  | 14/11/2026, 17:11:39 | value=0 |
| Hc3FlowTemp |  |  | 14/11/2026, 17:11:39 | value=20 |
| Hc3HeatCurve |  |  | 14/11/2026, 17:11:40 | value=1.2 |
| Hc3HeatCurveAdaption |  |  | 14/11/2026, 17:11:40 | value=0 |
| Hc3MaxFlowTempDesired |  |  | 14/11/2026, 17:11:41 | value=90 |
| Hc3MinFlowTempDesired |  |  | 14/11/2026, 17:11:41 | value=15 |
| Hc3MixerMovement |  |  | 14/11/2026, 17:11:42 | value=0 |
| Hc3PumpStatus |  |  | 14/11/2026, 17:11:42 | value=0 |
| Hc3RoomTempSwitchOn |  |  | 14/11/2026, 17:11:43 | value=off |
| Hc3Status |  |  | 14/11/2026, 17:11:43 | value=0 |
| Hc3SummerTempLimit |  |  | 14/11/2026, 17:11:44 | value=21 |
| HcStorageTempBottom |  |  | 14/11/2026, 17:11:44 | — |
| HcStorageTempTop |  |  | 14/11/2026, 17:11:45 | — |
| HolidayEndPeriod |  |  | 14/11/2026, 17:11:46 | value=27.11.2023 |
| HolidayStartPeriod |  |  | 14/11/2026, 17:11:47 | value=27.11.2023 |
| HolidayTemp |  |  | 14/11/2026, 17:11:48 | value=19 |
| HwcBankHolidayEndPeriod |  |  | 14/11/2026, 17:11:07 | value=25.06.2020 |
| HwcBankHolidayStartPeriod |  |  | 14/11/2026, 17:11:12 | value=25.06.2020 |
| HwcFlowTemp |  |  | 14/11/2026, 17:11:50 | value=0 |
| HwcHolidayEndPeriod |  |  | 14/11/2026, 17:11:46 | value=27.11.2023 |
| HwcHolidayStartPeriod |  |  | 14/11/2026, 17:11:47 | value=27.11.2023 |
| HwcLockTime |  |  | 14/11/2026, 17:11:51 | value=30 |
| HwcMaxFlowTempDesired |  |  | 14/11/2026, 17:11:52 | value=80 |
| HwcOpMode |  |  | 14/11/2026, 17:11:52 | value=auto |
| HwcParallelLoading |  |  | 14/11/2026, 17:11:53 | value=off |
| HwcSFMode |  |  | 14/11/2026, 17:11:53 | value=auto |
| HwcStorageTemp |  |  | 14/11/2026, 17:11:54 | — |
| HwcStorageTempBottom |  |  | 14/11/2026, 17:11:54 | — |
| HwcStorageTempTop |  |  | 14/11/2026, 17:11:54 | — |
| HwcTempDesired |  |  | 14/11/2026, 17:11:55 | value=60 |
| HwcTimer_Friday |  |  | 14/11/2026, 17:11:56 | 0=05:30; 1=22:00; 2=-:-; 3=-:-; 4=-:-; 5=-:- |
| HwcTimer_Monday |  |  | 14/11/2026, 17:11:57 | 0=05:30; 1=22:00; 2=-:-; 3=-:-; 4=-:-; 5=-:- |
| HwcTimer_Saturday |  |  | 14/11/2026, 17:11:57 | 0=07:00; 1=23:30; 2=-:-; 3=-:-; 4=-:-; 5=-:- |
| HwcTimer_Sunday |  |  | 14/11/2026, 17:11:58 | 0=07:00; 1=22:00; 2=-:-; 3=-:-; 4=-:-; 5=-:- |
| HwcTimer_Thursday |  |  | 14/11/2026, 17:11:58 | 0=05:30; 1=22:00; 2=-:-; 3=-:-; 4=-:-; 5=-:- |
| HwcTimer_Tuesday |  |  | 14/11/2026, 17:11:59 | 0=05:30; 1=22:00; 2=-:-; 3=-:-; 4=-:-; 5=-:- |
| HwcTimer_Wednesday |  |  | 14/11/2026, 17:11:59 | 0=05:30; 1=22:00; 2=-:-; 3=-:-; 4=-:-; 5=-:- |
| HydraulicScheme |  |  | 14/11/2026, 17:12:00 | value=8 |
| Installer1 |  |  | 14/11/2026, 17:12:02 | value=TERMOC |
| Installer2 |  |  | 14/11/2026, 17:12:04 | value=ONTROL |
| KeyCodeforConfigMenu |  |  | 14/11/2026, 17:12:05 | value=0 |
| MaintenanceDate |  |  | 14/11/2026, 17:11:19 | value=30.12.2027 |
| MaintenanceDue |  |  | 14/11/2026, 17:12:07 | value=no |
| ManualCooling |  |  | 14/11/2026, 17:12:08 | value=0 |
| MaxCylinderChargeTime |  |  | 14/11/2026, 17:12:08 | value=45 |
| MaxRoomHumidity |  |  | 14/11/2026, 17:01:49 | value=70 |
| MultiRelaySetting |  |  | 14/11/2026, 17:12:09 | value=circulation |
| NoiseReductionTimer_Friday |  |  | 14/11/2026, 17:12:10 | 0=06:00; 1=22:00; 2=-:-; 3=-:-; 4=-:-; 5=-:- |
| NoiseReductionTimer_Monday |  |  | 14/11/2026, 17:12:10 | 0=06:00; 1=22:00; 2=-:-; 3=-:-; 4=-:-; 5=-:- |
| NoiseReductionTimer_Saturday |  |  | 14/11/2026, 17:12:11 | 0=07:30; 1=23:30; 2=-:-; 3=-:-; 4=-:-; 5=-:- |
| NoiseReductionTimer_Sunday |  |  | 14/11/2026, 17:12:12 | 0=07:30; 1=22:00; 2=-:-; 3=-:-; 4=-:-; 5=-:- |
| NoiseReductionTimer_Thursday |  |  | 14/11/2026, 17:12:12 | 0=06:00; 1=22:00; 2=-:-; 3=-:-; 4=-:-; 5=-:- |
| NoiseReductionTimer_Tuesday |  |  | 14/11/2026, 17:12:13 | 0=06:00; 1=22:00; 2=-:-; 3=-:-; 4=-:-; 5=-:- |
| NoiseReductionTimer_Wednesday |  |  | 14/11/2026, 17:12:14 | 0=06:00; 1=22:00; 2=-:-; 3=-:-; 4=-:-; 5=-:- |
| OpMode |  |  | 14/11/2026, 17:12:14 | value=day |
| OpModeCooling |  |  | 14/11/2026, 17:12:14 | value=off |
| OpModeEffect |  |  | 14/11/2026, 17:12:14 | value=alle |
| OpModeVentilation |  |  | 14/11/2026, 17:12:15 | value=auto |
| OutsideTempAvg |  |  | 14/11/2026, 17:12:17 | value=10 |
| PhoneNumber1 |  |  | 14/11/2026, 17:12:17 | value=054177 |
| PhoneNumber2 |  |  | 14/11/2026, 17:12:18 | value=6308   |
| PrEnergySum |  |  | 14/11/2026, 17:12:19 | value=90 |
| PrEnergySumHc |  |  | 14/11/2026, 17:07:35 | value=8596 |
| PrEnergySumHcLastMonth |  |  | 14/11/2026, 17:07:35 | value=0 |
| PrEnergySumHcThisMonth |  |  | 14/11/2026, 17:07:35 | value=0 |
| PrEnergySumHwc |  |  | 14/11/2026, 17:12:19 | value=999999 |
| PrEnergySumHwcLastMonth |  |  | 14/11/2026, 17:12:19 | value=0 |
| PrEnergySumHwcThisMonth |  |  | 14/11/2026, 17:12:19 | value=0 |
| PrFuelSum |  |  | 14/11/2026, 17:12:21 | value=0 |
| PrFuelSumHc |  |  | 14/11/2026, 17:12:21 | value=0 |
| PrFuelSumHcLastMonth |  |  | 14/11/2026, 17:12:21 | value=0 |
| PrFuelSumHcThisMonth |  |  | 14/11/2026, 17:12:21 | value=0 |
| PrFuelSumHwc |  |  | 14/11/2026, 17:12:21 | value=0 |
| PrFuelSumHwcLastMonth |  |  | 14/11/2026, 17:12:22 | value=0 |
| PrFuelSumHwcThisMonth |  |  | 14/11/2026, 17:12:22 | value=0 |
| PumpAdditionalTime |  |  | 14/11/2026, 17:12:24 | value=5 |
| SFMode |  |  | 14/11/2026, 17:12:25 | value=auto |
| SolarYieldTotal |  |  | 14/11/2026, 17:12:26 | value=0 |
| SystemFlowTemp |  |  | 14/11/2026, 17:12:27 | value=20 |
| TariffTimer_Friday |  |  | 14/11/2026, 17:12:27 | 0=11:00; 1=13:00; 2=-:-; 3=-:-; 4=-:-; 5=-:- |
| TariffTimer_Monday |  |  | 14/11/2026, 17:12:28 | 0=11:00; 1=13:00; 2=-:-; 3=-:-; 4=-:-; 5=-:- |
| TariffTimer_Saturday |  |  | 14/11/2026, 17:12:28 | 0=11:00; 1=13:00; 2=-:-; 3=-:-; 4=-:-; 5=-:- |
| TariffTimer_Sunday |  |  | 14/11/2026, 17:12:29 | 0=11:00; 1=13:00; 2=-:-; 3=-:-; 4=-:-; 5=-:- |
| TariffTimer_Thursday |  |  | 14/11/2026, 17:12:29 | 0=11:00; 1=13:00; 2=-:-; 3=-:-; 4=-:-; 5=-:- |
| TariffTimer_Tuesday |  |  | 14/11/2026, 17:12:30 | 0=11:00; 1=13:00; 2=-:-; 3=-:-; 4=-:-; 5=-:- |
| TariffTimer_Wednesday |  |  | 14/11/2026, 17:12:30 | 0=11:00; 1=13:00; 2=-:-; 3=-:-; 4=-:-; 5=-:- |
| Time |  |  | 14/11/2026, 17:12:31 | value=17:11:22 |
| VentilationDay |  |  | 14/11/2026, 17:12:39 | value=0 |
| VentilationNight |  |  | 14/11/2026, 17:12:40 | value=0 |
| VentilationTimer_Friday |  |  | 14/11/2026, 17:12:31 | 0=00:00; 1=00:00; 2=00:00; 3=00:00; 4=00:00; 5=00:00 |
| VentilationTimer_Monday |  |  | 14/11/2026, 17:12:31 | 0=00:00; 1=00:00; 2=00:00; 3=00:00; 4=00:00; 5=00:00 |
| VentilationTimer_Saturday |  |  | 14/11/2026, 17:12:31 | 0=00:00; 1=00:00; 2=00:00; 3=00:00; 4=00:00; 5=00:00 |
| VentilationTimer_Sunday |  |  | 14/11/2026, 17:12:31 | 0=00:00; 1=00:00; 2=00:00; 3=00:00; 4=00:00; 5=00:00 |
| VentilationTimer_Thursday |  |  | 14/11/2026, 17:12:31 | 0=00:00; 1=00:00; 2=00:00; 3=00:00; 4=00:00; 5=00:00 |
| VentilationTimer_Tuesday |  |  | 14/11/2026, 17:12:32 | 0=00:00; 1=00:00; 2=00:00; 3=00:00; 4=00:00; 5=00:00 |
| VentilationTimer_Wednesday |  |  | 14/11/2026, 17:12:32 | 0=00:00; 1=00:00; 2=00:00; 3=00:00; 4=00:00; 5=00:00 |
| WaterPressure |  |  | 14/11/2026, 17:12:43 | — |
| YieldTotal |  |  | 14/11/2026, 17:12:44 | value=999999 |
| Z1ActualRoomTempDesired |  |  | 14/11/2026, 17:01:48 | value=17.5 |
| Z1BankHolidayEndPeriod |  |  | 14/11/2026, 17:11:08 | value=25.06.2020 |
| Z1BankHolidayStartPeriod |  |  | 14/11/2026, 17:11:12 | value=25.06.2020 |
| Z1CoolingTemp |  |  | 14/11/2026, 17:12:45 | value=26.5 |
| Z1CoolingTimer_Friday |  |  | 14/11/2026, 17:12:32 | 0=09:00; 1=20:00; 2=-:-; 3=-:-; 4=-:-; 5=-:- |
| Z1CoolingTimer_Monday |  |  | 14/11/2026, 17:12:32 | 0=09:00; 1=20:00; 2=-:-; 3=-:-; 4=-:-; 5=-:- |
| Z1CoolingTimer_Saturday |  |  | 14/11/2026, 17:12:32 | 0=09:00; 1=20:00; 2=-:-; 3=-:-; 4=-:-; 5=-:- |
| Z1CoolingTimer_Sunday |  |  | 14/11/2026, 17:12:32 | 0=09:00; 1=20:00; 2=-:-; 3=-:-; 4=-:-; 5=-:- |
| Z1CoolingTimer_Thursday |  |  | 14/11/2026, 17:12:33 | 0=10:00; 1=20:00; 2=-:-; 3=-:-; 4=-:-; 5=-:- |
| Z1CoolingTimer_Tuesday |  |  | 14/11/2026, 17:12:33 | 0=09:00; 1=20:00; 2=-:-; 3=-:-; 4=-:-; 5=-:- |
| Z1CoolingTimer_Wednesday |  |  | 14/11/2026, 17:12:33 | 0=09:00; 1=20:00; 2=-:-; 3=-:-; 4=-:-; 5=-:- |
| Z1DayTemp |  |  | 14/11/2026, 17:13:07 | value=17.5 |
| Z1HolidayEndPeriod |  |  | 14/11/2026, 17:11:46 | value=27.11.2023 |
| Z1HolidayStartPeriod |  |  | 14/11/2026, 17:11:48 | value=27.11.2023 |
| Z1HolidayTemp |  |  | 14/11/2026, 17:11:49 | value=19 |
| Z1Name1 |  |  | 14/11/2026, 17:12:49 | value=ZONE  |
| Z1Name2 |  |  | 14/11/2026, 17:12:50 | value=1     |
| Z1NightTemp |  |  | 14/11/2026, 17:13:07 | value=19 |
| Z1OpMode |  |  | 14/11/2026, 17:13:09 | value=day |
| Z1OpModeCooling |  |  | 14/11/2026, 17:13:09 | value=off |
| Z1QuickVetoTemp |  |  | 14/11/2026, 17:12:50 | value=24 |
| Z1RoomTemp |  |  | 14/11/2026, 17:13:07 | value=20.5375 |
| Z1RoomZoneMapping |  |  | 14/11/2026, 17:12:51 | value=VRC700 |
| Z1SFMode |  |  | 14/11/2026, 17:12:25 | value=auto |
| Z1Shortname |  |  | 14/11/2026, 17:12:51 | value=ZONE 1 |
| Z1Timer_Friday |  |  | 14/11/2026, 17:12:33 | 0=04:00; 1=08:00; 2=15:30; 3=20:30; 4=-:-; 5=-:- |
| Z1Timer_Monday |  |  | 14/11/2026, 17:12:33 | 0=04:00; 1=08:00; 2=15:30; 3=20:30; 4=-:-; 5=-:- |
| Z1Timer_Saturday |  |  | 14/11/2026, 17:12:33 | 0=07:00; 1=09:30; 2=13:00; 3=19:00; 4=-:-; 5=-:- |
| Z1Timer_Sunday |  |  | 14/11/2026, 17:12:33 | 0=07:00; 1=09:30; 2=13:00; 3=19:00; 4=-:-; 5=-:- |
| Z1Timer_Thursday |  |  | 14/11/2026, 17:12:34 | 0=04:00; 1=08:00; 2=15:30; 3=20:30; 4=-:-; 5=-:- |
| Z1Timer_Tuesday |  |  | 14/11/2026, 17:12:34 | 0=04:00; 1=08:00; 2=15:30; 3=20:30; 4=-:-; 5=-:- |
| Z1Timer_Wednesday |  |  | 14/11/2026, 17:12:34 | 0=04:00; 1=08:00; 2=15:30; 3=20:30; 4=-:-; 5=-:- |
| Z1ValveStatus |  |  | 14/11/2026, 17:12:58 | value=1 |
| Z2ActualRoomTempDesired |  |  | 14/11/2026, 17:12:58 | value=0 |
| Z2BankHolidayEndPeriod |  |  | 14/11/2026, 17:11:08 | value=25.06.2020 |
| Z2BankHolidayStartPeriod |  |  | 14/11/2026, 17:11:12 | value=25.06.2020 |
| Z2CoolingTemp |  |  | 14/11/2026, 17:13:00 | value=26.5 |
| Z2CoolingTimer_Friday |  |  | 14/11/2026, 17:12:34 | 0=06:00; 1=22:00; 2=-:-; 3=-:-; 4=-:-; 5=-:- |
| Z2CoolingTimer_Monday |  |  | 14/11/2026, 17:12:34 | 0=06:00; 1=22:00; 2=-:-; 3=-:-; 4=-:-; 5=-:- |
| Z2CoolingTimer_Saturday |  |  | 14/11/2026, 17:12:34 | 0=07:30; 1=23:30; 2=-:-; 3=-:-; 4=-:-; 5=-:- |
| Z2CoolingTimer_Sunday |  |  | 14/11/2026, 17:12:35 | 0=07:30; 1=22:00; 2=-:-; 3=-:-; 4=-:-; 5=-:- |
| Z2CoolingTimer_Thursday |  |  | 14/11/2026, 17:12:35 | 0=06:00; 1=22:00; 2=-:-; 3=-:-; 4=-:-; 5=-:- |
| Z2CoolingTimer_Tuesday |  |  | 14/11/2026, 17:12:35 | 0=06:00; 1=22:00; 2=-:-; 3=-:-; 4=-:-; 5=-:- |
| Z2CoolingTimer_Wednesday |  |  | 14/11/2026, 17:12:35 | 0=06:00; 1=22:00; 2=-:-; 3=-:-; 4=-:-; 5=-:- |
| Z2DayTemp |  |  | 14/11/2026, 17:13:09 | value=17.5 |
| Z2HolidayEndPeriod |  |  | 14/11/2026, 17:11:46 | value=27.11.2023 |
| Z2HolidayStartPeriod |  |  | 14/11/2026, 17:11:48 | value=27.11.2023 |
| Z2HolidayTemp |  |  | 14/11/2026, 17:11:49 | value=19 |
| Z2Name1 |  |  | 14/11/2026, 17:13:11 | value=ZONE  |
| Z2Name2 |  |  | 14/11/2026, 17:13:12 | value=2     |
| Z2NightTemp |  |  | 14/11/2026, 17:13:12 | value=21 |
| Z2OpMode |  |  | 14/11/2026, 17:12:15 | value=day |
| Z2OpModeCooling |  |  | 14/11/2026, 17:12:15 | value=off |
| Z2QuickVetoTemp |  |  | 14/11/2026, 17:13:13 | value=24 |
| Z2RoomTemp |  |  | 14/11/2026, 17:13:14 | — |
| Z2RoomZoneMapping |  |  | 14/11/2026, 17:13:14 | value=none |
| Z2SFMode |  |  | 14/11/2026, 17:12:25 | value=auto |
| Z2Shortname |  |  | 14/11/2026, 17:13:15 | value=ZONE 2 |
| Z2Timer_Friday |  |  | 14/11/2026, 17:12:35 | 0=06:00; 1=22:00; 2=-:-; 3=-:-; 4=-:-; 5=-:- |
| Z2Timer_Monday |  |  | 14/11/2026, 17:12:35 | 0=06:00; 1=22:00; 2=-:-; 3=-:-; 4=-:-; 5=-:- |
| Z2Timer_Saturday |  |  | 14/11/2026, 17:12:36 | 0=07:30; 1=23:30; 2=-:-; 3=-:-; 4=-:-; 5=-:- |
| Z2Timer_Sunday |  |  | 14/11/2026, 17:12:36 | 0=07:30; 1=22:00; 2=-:-; 3=-:-; 4=-:-; 5=-:- |
| Z2Timer_Thursday |  |  | 14/11/2026, 17:12:36 | 0=06:00; 1=22:00; 2=-:-; 3=-:-; 4=-:-; 5=-:- |
| Z2Timer_Tuesday |  |  | 14/11/2026, 17:12:36 | 0=06:00; 1=22:00; 2=-:-; 3=-:-; 4=-:-; 5=-:- |
| Z2Timer_Wednesday |  |  | 14/11/2026, 17:12:36 | 0=06:00; 1=22:00; 2=-:-; 3=-:-; 4=-:-; 5=-:- |
| Z2ValveStatus |  |  | 14/11/2026, 17:13:18 | value=0 |
| Z3ActualRoomTempDesired |  |  | 14/11/2026, 17:13:19 | value=0 |
| Z3BankHolidayEndPeriod |  |  | 14/11/2026, 17:11:08 | value=25.06.2020 |
| Z3BankHolidayStartPeriod |  |  | 14/11/2026, 17:11:13 | value=25.06.2020 |
| Z3CoolingTemp |  |  | 14/11/2026, 17:13:20 | value=26.5 |
| Z3CoolingTimer_Friday |  |  | 14/11/2026, 17:12:37 | 0=06:00; 1=22:00; 2=-:-; 3=-:-; 4=-:-; 5=-:- |
| Z3CoolingTimer_Monday |  |  | 14/11/2026, 17:12:37 | 0=06:00; 1=22:00; 2=-:-; 3=-:-; 4=-:-; 5=-:- |
| Z3CoolingTimer_Saturday |  |  | 14/11/2026, 17:12:37 | 0=07:30; 1=23:30; 2=-:-; 3=-:-; 4=-:-; 5=-:- |
| Z3CoolingTimer_Sunday |  |  | 14/11/2026, 17:12:37 | 0=07:30; 1=22:00; 2=-:-; 3=-:-; 4=-:-; 5=-:- |
| Z3CoolingTimer_Thursday |  |  | 14/11/2026, 17:12:37 | 0=06:00; 1=22:00; 2=-:-; 3=-:-; 4=-:-; 5=-:- |
| Z3CoolingTimer_Tuesday |  |  | 14/11/2026, 17:12:38 | 0=06:00; 1=22:00; 2=-:-; 3=-:-; 4=-:-; 5=-:- |
| Z3CoolingTimer_Wednesday |  |  | 14/11/2026, 17:12:38 | 0=06:00; 1=22:00; 2=-:-; 3=-:-; 4=-:-; 5=-:- |
| Z3DayTemp |  |  | 14/11/2026, 17:13:23 | value=17.5 |
| Z3HolidayEndPeriod |  |  | 14/11/2026, 17:11:46 | value=27.11.2023 |
| Z3HolidayStartPeriod |  |  | 14/11/2026, 17:11:48 | value=27.11.2023 |
| Z3HolidayTemp |  |  | 14/11/2026, 17:11:49 | value=19 |
| Z3Name1 |  |  | 14/11/2026, 17:13:24 | value=ZONE  |
| Z3Name2 |  |  | 14/11/2026, 17:13:25 | value=3     |
| Z3NightTemp |  |  | 14/11/2026, 17:13:26 | value=21 |
| Z3OpMode |  |  | 14/11/2026, 17:12:15 | value=day |
| Z3OpModeCooling |  |  | 14/11/2026, 17:12:15 | value=off |
| Z3QuickVetoTemp |  |  | 14/11/2026, 17:13:27 | value=24 |
| Z3RoomTemp |  |  | 14/11/2026, 17:13:27 | — |
| Z3RoomZoneMapping |  |  | 14/11/2026, 17:13:28 | value=none |
| Z3SFMode |  |  | 14/11/2026, 17:12:25 | value=auto |
| Z3Shortname |  |  | 14/11/2026, 17:13:29 | value=ZONE 3 |
| Z3Timer_Friday |  |  | 14/11/2026, 17:12:38 | 0=06:00; 1=22:00; 2=-:-; 3=-:-; 4=-:-; 5=-:- |
| Z3Timer_Monday |  |  | 14/11/2026, 17:12:38 | 0=06:00; 1=22:00; 2=-:-; 3=-:-; 4=-:-; 5=-:- |
| Z3Timer_Saturday |  |  | 14/11/2026, 17:12:38 | 0=07:30; 1=23:30; 2=-:-; 3=-:-; 4=-:-; 5=-:- |
| Z3Timer_Sunday |  |  | 14/11/2026, 17:12:38 | 0=07:30; 1=22:00; 2=-:-; 3=-:-; 4=-:-; 5=-:- |
| Z3Timer_Thursday |  |  | 14/11/2026, 17:12:39 | 0=06:00; 1=22:00; 2=-:-; 3=-:-; 4=-:-; 5=-:- |
| Z3Timer_Tuesday |  |  | 14/11/2026, 17:12:39 | 0=06:00; 1=22:00; 2=-:-; 3=-:-; 4=-:-; 5=-:- |
| Z3Timer_Wednesday |  |  | 14/11/2026, 17:12:39 | 0=06:00; 1=22:00; 2=-:-; 3=-:-; 4=-:-; 5=-:- |
| Z3ValveStatus |  |  | 14/11/2026, 17:13:32 | value=0 |

### Broadcast (8)

| Messaggio | Spontaneo | Scrivibile | Ultimo aggiornamento | Campi |
|---|---|---|---|---|
| Datetime | sì |  | mai | — |
| Error | sì |  | mai | — |
| HwcStatus | sì |  | mai | — |
| IdAnswer | sì |  | mai | — |
| Load | sì |  | mai | — |
| Outsidetemp | sì |  | 14/11/2026, 17:13:19 | value=10.375 |
| Signoflife | sì |  | mai | — |
| Vdatetime | sì |  | 14/11/2026, 17:13:16 | time=17:12:07; date=14.11.2026 |

### hmu (131)

| Messaggio | Spontaneo | Scrivibile | Ultimo aggiornamento | Campi |
|---|---|---|---|---|
| AirIntakeTemp |  |  | 14/11/2026, 17:07:27 | value=9.25 |
| BuildingCircuitFlow |  |  | mai | — |
| BuildingPumpHours | sì |  | mai | — |
| BuildingPumpHours |  |  | mai | — |
| BuildingPumpStarts | sì |  | mai | — |
| BuildingPumpStarts |  |  | mai | — |
| CompressorHours | sì |  | mai | — |
| CompressorHours |  |  | 14/11/2026, 17:07:31 | value=13182 |
| CompressorHysteresisCooling |  |  | mai | — |
| CompressorHysteresisHc |  |  | mai | — |
| CompressorStarts | sì |  | mai | — |
| CompressorStarts |  |  | 14/11/2026, 17:07:33 | value=7563 |
| ConsumptionThisYear1 |  |  | mai | — |
| ConsumptionThisYear10 |  |  | mai | — |
| ConsumptionThisYear11 |  |  | mai | — |
| ConsumptionThisYear12 |  |  | mai | — |
| ConsumptionThisYear2 |  |  | mai | — |
| ConsumptionThisYear3 |  |  | mai | — |
| ConsumptionThisYear4 |  |  | mai | — |
| ConsumptionThisYear5 |  |  | mai | — |
| ConsumptionThisYear6 |  |  | mai | — |
| ConsumptionThisYear7 |  |  | mai | — |
| ConsumptionThisYear8 |  |  | mai | — |
| ConsumptionThisYear9 |  |  | mai | — |
| ConsumptionTotal |  |  | mai | — |
| CopHc |  |  | mai | — |
| CopHcMonth |  |  | mai | — |
| CopHwc |  |  | mai | — |
| CopHwcMonth |  |  | mai | — |
| CurrentCompressorUtil |  |  | 14/11/2026, 17:13:24 | value=0 |
| CurrentConsumedPower |  |  | 14/11/2026, 17:13:06 | value=0 |
| Currenterror |  |  | 14/11/2026, 17:13:07 | error=—; error_1=—; error_2=—; error_3=—; error_4=— |
| CurrentYieldPower |  |  | 14/11/2026, 17:13:06 | value=0 |
| DateTime |  |  | mai | — |
| EEVSteps | sì |  | mai | — |
| EEVSteps |  |  | mai | — |
| EnergyIntegral |  |  | mai | — |
| Errorhistory |  |  | mai | — |
| Fan1Hours | sì |  | mai | — |
| Fan1Hours |  |  | mai | — |
| Fan1Starts | sì |  | mai | — |
| Fan1Starts |  |  | mai | — |
| Fan2Hours | sì |  | mai | — |
| Fan2Hours |  |  | mai | — |
| Fan2Starts | sì |  | mai | — |
| Fan2Starts |  |  | mai | — |
| FlowPressure |  |  | mai | — |
| FlowTemp |  |  | 14/11/2026, 17:13:00 | value=20 |
| FourWayValveHours | sì |  | mai | — |
| FourWayValveHours |  |  | mai | — |
| FourWayValveSwitches | sì |  | mai | — |
| FourWayValveSwitches |  |  | mai | — |
| FourWayValveSwitchingOperations | sì |  | mai | — |
| FourWayValveSwitchingOperations |  |  | mai | — |
| HcBivalencePoint |  |  | mai | — |
| HcModeActive |  |  | mai | — |
| HeatCurve |  |  | mai | — |
| Hours |  |  | mai | — |
| HoursCool |  |  | mai | — |
| HoursHc |  |  | mai | — |
| HoursHwc |  |  | mai | — |
| HwcBivalencePoint |  |  | mai | — |
| HwcChargeHysteresis |  |  | mai | — |
| HwcMode |  |  | mai | — |
| HwcModeActive |  |  | mai | — |
| ImmersionHeaterMode |  |  | mai | — |
| MaxFlowTemp |  |  | 14/11/2026, 17:13:00 | — |
| MinFlowTemp |  |  | 14/11/2026, 17:13:00 | — |
| RunDataAirInletTemp |  |  | mai | — |
| RunDataBuildingCPumpPower |  |  | mai | — |
| RunDataCompressorInletTemp |  |  | mai | — |
| RunDataCompressorOutletTemp |  |  | mai | — |
| RunDataCompressorSpeed |  |  | mai | — |
| RunDataEEVOutletTemp |  |  | mai | — |
| RunDataEEVPositionAbs |  |  | mai | — |
| RunDataElectricPowerConsumption |  |  | mai | — |
| RunDataFan1Speed |  |  | mai | — |
| RunDataFan2Speed |  |  | mai | — |
| RunDataFlowTemp |  |  | mai | — |
| RunDataHighPressure |  |  | mai | — |
| RunDataReturnTemp |  |  | mai | — |
| RunDataStatuscode |  |  | mai | — |
| RunStats4PortValveHours |  |  | mai | — |
| RunStats4PortValveSwitches |  |  | mai | — |
| RunStatsBuildingCPumpStarts |  |  | mai | — |
| RunStatsBuildingPumpHours |  |  | mai | — |
| RunStatsCompressorHc |  |  | mai | — |
| RunStatsCompressorHours |  |  | mai | — |
| RunStatsCompressorHwc |  |  | mai | — |
| RunStatsCompressorStarts |  |  | mai | — |
| RunStatsFan1Hours |  |  | mai | — |
| RunStatsFan1Starts |  |  | mai | — |
| RunStatsFan2Hours |  |  | mai | — |
| RunStatsFan2Starts |  |  | mai | — |
| RunStatsHcHours |  |  | mai | — |
| RunStatsHMUHours |  |  | mai | — |
| RunStatsHwcHours |  |  | mai | — |
| SetMode | sì | sì | 14/11/2026, 17:13:27 | hcmode=auto; flowtempdesired=21.5; hwctempdesired=—; hwcflowtempdesired=—; disablehc=0; disablehwctapping=1; disablehwcload=1; remotecontrolhcpump=0; releasebackup=0; releasecooling=0 |
| SourcePressure |  |  | mai | — |
| SourceTempOutput |  |  | mai | — |
| State |  |  | 14/11/2026, 17:13:28 | energy=0; energy_1=0; onoff=on; state=ready |
| Status |  |  | mai | — |
| Status01 |  |  | 14/11/2026, 17:13:26 | temp=20; temp_1=20; temp_2=—; temp_3=—; temp_4=—; pumpstate=off |
| Status02 |  |  | mai | — |
| Status16 |  |  | mai | — |
| StatusCirPump | sì | sì | 14/11/2026, 17:13:19 | value=off |
| SummerSwitchOffTemp |  |  | mai | — |
| TargetFlowTemp |  |  | 14/11/2026, 17:13:02 | value=21.5 |
| TargetTempHc |  |  | mai | — |
| TargetTempHwc |  |  | mai | — |
| TotalEnergyUsage |  |  | mai | — |
| YieldCoolDay |  |  | mai | — |
| YieldHc |  |  | mai | — |
| YieldHcDay |  |  | 14/11/2026, 17:07:35 | value=0 |
| YieldHcMonth |  |  | mai | — |
| YieldHwc |  |  | mai | — |
| YieldHwcDay |  |  | mai | — |
| YieldHwcMonth |  |  | mai | — |
| YieldThisYear1 |  |  | mai | — |
| YieldThisYear10 |  |  | mai | — |
| YieldThisYear11 |  |  | mai | — |
| YieldThisYear12 |  |  | mai | — |
| YieldThisYear2 |  |  | mai | — |
| YieldThisYear3 |  |  | mai | — |
| YieldThisYear4 |  |  | mai | — |
| YieldThisYear5 |  |  | mai | — |
| YieldThisYear6 |  |  | mai | — |
| YieldThisYear7 |  |  | mai | — |
| YieldThisYear8 |  |  | mai | — |
| YieldThisYear9 |  |  | mai | — |
| YieldTotal |  |  | mai | — |

### scan.08 (1)

| Messaggio | Spontaneo | Scrivibile | Ultimo aggiornamento | Campi |
|---|---|---|---|---|
|  |  |  | 14/11/2026, 16:58:15 | MF=Vaillant; ID=HMU01; SW=0304; HW=8802 |

### Scan.08 (1)

| Messaggio | Spontaneo | Scrivibile | Ultimo aggiornamento | Campi |
|---|---|---|---|---|
| Id |  |  | 14/11/2026, 16:58:17 | prefix=21; year=17; week=27; product=0010019759; supplier=1610; counter=xxxxxx; suffix=N6 |

### scan.15 (1)

| Messaggio | Spontaneo | Scrivibile | Ultimo aggiornamento | Campi |
|---|---|---|---|---|
|  |  |  | 14/11/2026, 16:58:19 | MF=Vaillant; ID=70000; SW=0209; HW=4103 |

### Scan.15 (1)

| Messaggio | Spontaneo | Scrivibile | Ultimo aggiornamento | Campi |
|---|---|---|---|---|
| Id |  |  | 14/11/2026, 16:58:20 | prefix=21; year=16; week=20; product=0020171315; supplier=0082; counter=xxxxxx; suffix=N0 |

### scan.76 (1)

| Messaggio | Spontaneo | Scrivibile | Ultimo aggiornamento | Campi |
|---|---|---|---|---|
|  |  |  | 14/11/2026, 16:58:23 | MF=Vaillant; ID=VWZIO; SW=0111; HW=0103 |

### Scan.76 (1)

| Messaggio | Spontaneo | Scrivibile | Ultimo aggiornamento | Campi |
|---|---|---|---|---|
| Id |  |  | 14/11/2026, 16:58:23 | prefix=21; year=18; week=10; product=0020117049; supplier=0082; counter=xxxxxx; suffix=N9 |

### scan.e8 (1)

| Messaggio | Spontaneo | Scrivibile | Ultimo aggiornamento | Campi |
|---|---|---|---|---|
|  |  |  | 14/11/2026, 16:58:26 | MF=Vaillant; ID=FMU00; SW=0202; HW=6502 |

### Scan.e8 (1)

| Messaggio | Spontaneo | Scrivibile | Ultimo aggiornamento | Campi |
|---|---|---|---|---|
| Id |  |  | 14/11/2026, 16:58:26 | prefix=21; year=17; week=27; product=0010019759; supplier=1610; counter=xxxxxx; suffix=N6 |

