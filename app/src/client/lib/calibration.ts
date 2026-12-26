/**
 * Calibration prints on a printer's page (shared/calibration.ts). Admins
 * only, like the routes: the box that uses these is only drawn for admins,
 * and it fetches only while open.
 *
 * Refreshed by the server's news (any topic "calibrations", and "history",
 * which a print finishing announces), and every 5 s while a run is still
 * slicing, sending or printing.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import type { CalibrationInput, CalibrationResultInput, CalibrationView } from "@shared/calibration";

import { anyLive } from "../pages/printer/calibrate-logic";
import { keys, request } from "./api";
import { profileKeys } from "./profiles";

export const calibrationKeys = {
  all: ["calibrations"] as const,
  of: (code: string) => ["calibrations", code] as const,
};

const base = (code: string) => `/printers/${encodeURIComponent(code)}/calibrations`;

/** This printer's runs, newest first. */
export const useCalibrations = (code: string, enabled = true) =>
  useQuery({
    queryKey: calibrationKeys.of(code),
    queryFn: () => request<CalibrationView[]>(base(code)),
    enabled,
    refetchInterval: (q) => (anyLive(q.state.data) ? 5_000 : false),
  });

/** Slice and send a test. */
export const useStartCalibration = (code: string) => {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: CalibrationInput) => request<CalibrationView>(base(code), { method: "POST", json: input }),
    onSettled: () => client.invalidateQueries({ queryKey: calibrationKeys.of(code) }),
  });
};

/** Save one of a printed run's values to its profile. The profile then shows as edited, here and in the plate builder. */
export const useSaveCalibrationResult = (code: string) => {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, index }: { id: string } & CalibrationResultInput) =>
      request<CalibrationView>(`${base(code)}/${encodeURIComponent(id)}/result`, { method: "POST", json: { index } satisfies CalibrationResultInput }),
    onSettled: () =>
      Promise.all([
        client.invalidateQueries({ queryKey: calibrationKeys.of(code) }),
        client.invalidateQueries({ queryKey: profileKeys.all }),
        client.invalidateQueries({ queryKey: keys.printOptions }),
      ]),
  });
};
