CREATE INDEX IF NOT EXISTS idx_iot_readings_floor_report_time
  ON public.iot_sensor_readings (master_id, node_address, received_at)
  INCLUDE (temperature, humidity)
  WHERE is_valid AND NOT retained;
