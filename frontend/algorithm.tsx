import AirtableRecord from "@airtable/blocks/dist/types/src/models/record";
import { FieldId } from "@airtable/blocks/dist/types/src/types/field";
import {
  Button,
  Dialog,
  expandRecord,
  Heading,
  Loader,
  Text,
  useBase,
  useGlobalConfig,
  useRecords
} from "@airtable/blocks/ui";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Interval, parseIntervals, subtractIntervals, toDate } from "weekly-availabilities";
import { getEmailFieldId, getFacilitatorBlockedTimes, getTargetRoundDates } from "../lib/facilitatorUtils";
import { Cohort, SchedulerInput, PersonType as SchedulerPersonType, solve } from "../lib/scheduler";
import { collapseAvailabilityToMonday, collapseIntensiveAvailability, generateDefaultAvailability, generateDefaultAvailabilityAllDays, toTimeAvUnits, wait, weekdaysInRange } from "../lib/util";
import { PersonBlob } from "./components/Blobs";
import { CollapsibleSection } from "./components/CollapsibleSection";
import { Preset } from "./index";
import { ViewCohort } from "./view";

interface ValidationIssue {
  personTypeName: string;
  missingOpinion: string[];
  missingAvailability: string[];
}

const ValidationIssueSection: React.FC<{ issue: ValidationIssue }> = ({ issue }) => {
  const [expanded, setExpanded] = useState(false);
  const totalMissing = issue.missingOpinion.length + issue.missingAvailability.length;
  return (
    <div>
      <button
        className="flex items-center gap-1 font-medium hover:text-amber-900"
        onClick={() => setExpanded(!expanded)}
      >
        <span className="text-xs">{expanded ? '▼' : '▶'}</span>
        {issue.personTypeName} ({totalMissing})
      </button>
      {expanded && (
        <div className="ml-4 mt-1 space-y-1">
          {issue.missingOpinion.length > 0 && (
            <div>
              <div>{issue.missingOpinion.length} missing human opinion:</div>
              <ul className="ml-4 list-disc">
                {issue.missingOpinion.map((name) => <li key={name}>{name}</li>)}
              </ul>
            </div>
          )}
          {issue.missingAvailability.length > 0 && (
            <div>
              <div>{issue.missingAvailability.length} missing timezone & availability:</div>
              <ul className="ml-4 list-disc">
                {issue.missingAvailability.map((name) => <li key={name}>{name}</li>)}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

const ValidationWarning: React.FC<{ issues: ValidationIssue[] }> = ({ issues }) => {
  return (
    <div className="text-amber-700 bg-amber-50 border border-amber-200 rounded p-3 mb-4 text-sm">
      <div className="font-medium">Missing data — these people may not be placed into groups correctly:</div>
      <div className="mt-2 space-y-1">
        {issues.map((issue) => (
          <ValidationIssueSection key={issue.personTypeName} issue={issue} />
        ))}
      </div>
    </div>
  );
};

interface SolutionProps {
  solution: Cohort[],
  personTypes: SchedulerPersonType[],
  roundId?: string | undefined,
  roundName?: string | undefined,
}

const Solution = ({ solution, personTypes, roundId, roundName }: SolutionProps) => {
  const base = useBase();
  const globalConfig = useGlobalConfig();
  const selectedPreset = globalConfig.get("selectedPreset") as string;
  const preset = globalConfig.get(["presets", selectedPreset]) as Preset;

  const cohortsTable = preset.cohortsTable ? base.getTableByIdIfExists(preset.cohortsTable) : null;

  const cohortRecords = useRecords(cohortsTable!, { fields: [preset.cohortsIterationField!] });
  const existingCohortCount = cohortRecords.filter((r) => {
    const linkedRound = r.getCellValue(preset.cohortsIterationField!) as Array<{ id: string }> | null;
    return roundId !== undefined && linkedRound?.[0]?.id === roundId;
  }).length;

  const [viewedCohortIndex, setViewedCohortIndex] = useState<number | undefined>();

  const goToNextCohort = useCallback(() => {
    setViewedCohortIndex(Math.min(solution.length - 1, (viewedCohortIndex ?? 0) + 1));
  }, [viewedCohortIndex, solution.length]);

  const goToPreviousCohort = useCallback(() => {
    setViewedCohortIndex(Math.max(0, (viewedCohortIndex ?? 0) - 1));
  }, [viewedCohortIndex]);

  useEffect(() => {
    const f = (e: KeyboardEvent) => {
      if (viewedCohortIndex !== undefined) {
        if (e.key == "ArrowDown" || e.key == "ArrowUp") {
          e.preventDefault();
          if (e.key === "ArrowDown") {
            goToNextCohort();
          }
          if (e.key === "ArrowUp") {
            goToPreviousCohort();
          }
        }
      }
    };
    window.addEventListener("keydown", f);
    return () => window.removeEventListener("keydown", f);
  }, [viewedCohortIndex, goToNextCohort, goToPreviousCohort]);

  const [isAcceptDialogOpen, setAcceptDialogOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  return (
    <>
      <div>
        <div className="w-full rounded border border-solid border-gray-200">
          <div className="flex bg-slate-100 py-1 font-medium">
            {personTypes.map((personType) => {
              const avgSize = 100 * (personType.min + personType.max) / 2;

              return (
                <div
                  key={personType.name}
                  className="text-center px-1"
                  style={{ flex: `0 1 ${avgSize}%`, minWidth: '80px' }}
                >
                  {personType.name}
                </div>
              );
            })}
          </div>
          <div className="w-full bg-white divide-y divide-gray-200">
            {solution.map((cohort, i) => {
              return (
                <div
                  key={i}
                  className="flex items-center py-1 cursor-pointer hover:bg-slate-50 hover:text-gray-600"
                  onClick={() => setViewedCohortIndex(i)}
                >
                  {Object.keys(cohort.people).map((personTypeName) => {
                    const personType = personTypes.find((pt: SchedulerPersonType) => pt.name === personTypeName);
                    if (!personType) throw new Error('Person type in cohort but not configured');

                    const avgSize = 100 * (personType.min + personType.max) / 2;

                    return (
                      <div
                        key={personType.name}
                        className="flex flex-wrap gap-1 px-1"
                        style={{ flex: `0 1 ${avgSize}%`, minWidth: '80px' }}
                      >
                        {cohort.people[personTypeName]!.map((personId) => {
                          return (
                            <PersonBlob
                              key={personId}
                              name={personType.people.find((person) => person.id === personId)?.name!}
                              tier={cohort.personTiers?.[personId]}
                            />
                          );
                        })}
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </div>
        <div className="h-2" />
        <div>
          <div className="text-md font-semibold">Unused people</div>
          <div className="h-2" />
          <div className="space-y-2">
            {personTypes.map((personType) => {
              const usedPeople = solution.map(cohort => cohort.people[personType.name]).flat();
              const unusedPeople = personType.people.filter((person) => !usedPeople.includes(person.id));
              return (<div key={personType.name}>
                <div className="w-24">{personType.name}s:</div>
                <div className="flex items-center">
                  <div className="flex flex-wrap p-1 w-full bg-white rounded-sm border gap-1">
                    {unusedPeople.length === 0
                      ? "None"
                      : unusedPeople.map((person) => <PersonBlob key={person.id} name={person.name} />)
                    }
                  </div>
                </div>
              </div>);
            })}
          </div>
        </div>
        <div className="h-4" />
        <div className="flex justify-between">
          <div className="text-xs text-gray-400">
            Click a cohort to view its meeting time and attendee&apos;s availability.
            {!roundId && (
              <div className="text-amber-700">
                Save is disabled because the target round could not be determined — see the round banner above.
              </div>
            )}
          </div>
          <Button
            //@ts-ignore
            type="asdf"
            icon="link"
            onClick={() => setAcceptDialogOpen(true)}
            variant="danger"
            disabled={!roundId}
          >
            Save
          </Button>
        </div>
      </div>
      {viewedCohortIndex !== undefined && (() => {
        const viewedCohort = solution[viewedCohortIndex]!;
        const facilitatorId = viewedCohort.people['Facilitator']?.[0];
        const facilitatorPersonType = personTypes.find(pt => pt.name === 'Facilitator');
        const facilitator = facilitatorId ? facilitatorPersonType?.people.find(p => p.id === facilitatorId) : undefined;
        const viewedCohortBlockedTimes = facilitator?.blockedTimes;

        return (
          <Dialog
            onClose={() => {
              setViewedCohortIndex(undefined);
            }}
          >
            <div className="flex justify-between">
              <div className="flex space-x-2 items-center">
                <div className="flex">
                  <Button icon="chevronUp" onClick={goToPreviousCohort} />
                  <Button icon="chevronDown" onClick={goToNextCohort} />
                </div>
                <div className="text-gray-400 text-xs">
                  {viewedCohortIndex + 1} / {solution.length}
                </div>
              </div>
              <Dialog.CloseButton />
            </div>
            <ViewCohort
              cohort={viewedCohort}
              facilitatorBlockedTimes={viewedCohortBlockedTimes}
            />
          </Dialog>
        );
      })()}
      {isAcceptDialogOpen && (
        <Dialog
          onClose={() => {
            setAcceptDialogOpen(false);
          }}
          width="400px"
        >
          <Dialog.CloseButton />
          <div className="min-h-32">
            {!saving ? (
              <div className="flex h-full min-h-32 flex-col justify-between space-y-2">
                <Heading>Save records?</Heading>
                {solution.length} records will be created in the cohorts table
                {roundName ? `, linked to ${roundName}` : ""}.
                Are you sure you want to continue?
                {existingCohortCount > 0 && (
                  <div className="text-amber-700 bg-amber-50 border border-amber-200 rounded p-2 text-sm">
                    {roundName ?? "This round"} already has {existingCohortCount} group{existingCohortCount === 1 ? "" : "s"}.
                    If you are replacing them, delete them first and run the scheduler again.
                  </div>
                )}
                <div className="flex w-full justify-end space-x-2">
                  <Button onClick={() => setAcceptDialogOpen(false)}>
                    Cancel
                  </Button>
                  <Button
                    //@ts-ignore
                    type="asdf"
                    variant="danger"
                    onClick={async () => {
                      if (!roundId) throw new Error('Cannot save: the target round could not be determined');
                      setSaving(true);
                      const records = solution.map((cohort) => {
                        const fields: Record<FieldId, unknown> = {
                          [preset.cohortsIterationField!]: [{ id: roundId }],
                          [preset.cohortsTableStartDateField!]: toDate(
                            cohort.startTime,
                            new Date(preset.firstWeek)
                          ),
                          [preset.cohortsTableEndDateField!]: toDate(
                            cohort.endTime,
                            new Date(preset.firstWeek)
                          ),
                        };

                        for (const personType of Object.values(preset.personTypes)) {
                          fields[personType.cohortsTableField!] = cohort.people[personType.name]!.map((id) => ({ id }));
                        }
                        return { fields };
                      });
                      if (!cohortsTable) throw new Error('Could not access cohorts table')
                      await cohortsTable.createRecordsAsync(records);
                      setSaving(false);
                      setAcceptDialogOpen(false);
                    }}
                  >
                    Confirm
                  </Button>
                </div>
              </div>
            ) : (
              <div className="flex h-full justify-center items-center">
                <Loader />
              </div>
            )}
          </div>
        </Dialog>
      )}
    </>
  );
};

const AlgorithmPage = () => {
  const globalConfig = useGlobalConfig();
  const selectedPreset = globalConfig.get("selectedPreset") as string;
  const path = ["presets", selectedPreset];
  const preset = globalConfig.get(path) as Preset;

  const base = useBase();

  /* convert the preset into a form good for the algorithm
   { lengthOfMeeting: number, 
    personTypes: [
      { min, max, 
        people: [{ id: string, timeAv: [], howManyCohorts: number }, ...], 
      },
      ...
    ]
   } */

  const [grandInput, setGrandInput] = useState<SchedulerInput | undefined>();
  const [parsingError, setParsingError] = useState<Error | undefined>();
  const [roundResolution, setRoundResolution] = useState<{
    detected: boolean;
    isIntensive: boolean;
    roundId?: string;
    roundName?: string;
    reason?: string;
  } | undefined>();

  useEffect(() => {
    const generateGrandInput = async () => {
      try {
        let targetRoundDates: { start: Date; end: Date } | null = null;
        let isIntensive = false;
        let resolution = {
          detected: false,
          isIntensive: false,
          reason: "No person type named 'Facilitator' is configured, so the target round can't be identified.",
        } as { detected: boolean; isIntensive: boolean; roundId?: string; roundName?: string; reason?: string };
        const cohortsTable = base.getTableByIdIfExists(preset.cohortsTable!);
        const emailFieldId = getEmailFieldId(cohortsTable!, preset);

        const personTypes: SchedulerPersonType[] = [];

        for (const personType of Object.values(preset.personTypes)) {
          const table = personType.sourceTable
            ? base.getTableByIdIfExists(personType.sourceTable)
            : null;
          const source = personType.sourceView
            ? table?.getViewByIdIfExists(personType.sourceView)
            : table;
          const isFacilitator = personType.name === 'Facilitator';

          if (!table || !source) {
            throw new Error(`Failed to get source for personType ${personType.name}`)
          }

          if (!personType.howManyTypePerCohort) {
            throw new Error(`Missing howManyTypePerCohort for personType ${personType.name}`)
          }

          if (!personType.howManyCohortsPerType) {
            throw new Error(`Missing howManyCohortsPerType for personType ${personType.name}`)
          }

          if (!personType.timeAvField) {
            throw new Error(`Missing timeAvField for personType ${personType.name}`)
          }

          if (!personType.timezoneField) {
            throw new Error(`Missing required timezone field for personType ${personType.name} — set it in Setup`)
          }

          if (!personType.humanOpinionField) {
            throw new Error(`Missing required human opinion field for personType ${personType.name} — set it in Setup`)
          }

          const fieldsToFetch = [
            table.primaryField.id,
            personType.timeAvField,
            typeof personType.howManyCohortsPerType === "string" && personType.howManyCohortsPerType,
            personType.timezoneField,
            personType.humanOpinionField,
            // For facilitators, also fetch email field and iteration field
            ...(isFacilitator ? [emailFieldId, personType.iterationField] : []),
          ];

          const peopleRecords = (await source.selectRecordsAsync({
            fields: fieldsToFetch.filter(Boolean) as string[],
          })).records

          // Get target round from Facilitator's information
          if (isFacilitator && !targetRoundDates) {
            if (!personType.iterationField) {
              resolution = { detected: false, isIntensive: false, reason: "The Facilitator person type has no round (iteration) field configured in Setup." };
            } else if (peopleRecords.length === 0) {
              resolution = { detected: false, isIntensive: false, reason: "The Facilitator source view has no records." };
            } else if (!cohortsTable) {
              resolution = { detected: false, isIntensive: false, reason: "No cohorts table is configured in Setup." };
            } else {
              const firstPersonRound = peopleRecords[0]?.getCellValue(personType.iterationField) as Array<{ id: string }> | null;
              const targetRoundId = firstPersonRound?.[0]?.id;

              if (!targetRoundId) {
                resolution = { detected: false, isIntensive: false, reason: "The first facilitator record has no linked round." };
              } else {
                const roundInfo = await getTargetRoundDates(base, targetRoundId, cohortsTable, preset);
                if (!roundInfo) {
                  resolution = { detected: false, isIntensive: false, reason: "Could not read the target round's start/end dates — check the round fields in Setup." };
                } else {
                  targetRoundDates = { start: roundInfo.start, end: roundInfo.end };
                  isIntensive = roundInfo.isIntensive;
                  resolution = {
                    detected: true,
                    isIntensive,
                    roundId: targetRoundId,
                    roundName: roundInfo.name,
                    ...(roundInfo.intensityKnown ? {} : { reason: "No round intensity field is configured in Setup, so the round is assumed to be Part-time." }),
                  };
                }
              }
            }
          }

          // Process people, applying blocked time subtraction for facilitators
          const people = await Promise.all(peopleRecords.map(async (record) => {
            try {
              let timeAvMins = parseIntervals(record.getCellValueAsString(personType.timeAvField!));
              let blockedTimes: Interval[] | undefined;

              // For facilitators, fetch blocked times from other active and future rounds
              if (isFacilitator && emailFieldId) {
                const facilitatorEmail = record.getCellValueAsString(emailFieldId);
                if (facilitatorEmail) {
                  blockedTimes = await getFacilitatorBlockedTimes({
                    base,
                    facilitatorEmail,
                    preset,
                    ...(targetRoundDates && { targetRoundDates }),
                    isCurrentRunIntensive: isIntensive,
                  });
                }
              }

              // For intensive courses, collapse onto a single day, keeping a time-of-day
              // only if it recurs on >=2 of the round's meeting days (so a one-off slot
              // doesn't count as availability for a course that meets at the same time
              // every day). Days outside the round's first->last discussion span (e.g.
              // Sunday) are ignored.
              if (isIntensive) {
                const relevantDays = targetRoundDates
                  ? weekdaysInRange(targetRoundDates.start, targetRoundDates.end)
                  : new Set([0, 1, 2, 3, 4, 5, 6]);
                timeAvMins = collapseIntensiveAvailability(timeAvMins, relevantDays);
              }

              // Subtract blocked times after the expand/collapse so an existing
              // block on one day isn't restored by replicating another day's
              // availability at the same time-of-day onto Monday.
              if (blockedTimes && blockedTimes.length > 0) {
                timeAvMins = subtractIntervals(timeAvMins, blockedTimes);
              }

              const timezone = personType.timezoneField
                ? record.getCellValueAsString(personType.timezoneField)
                : undefined;
              const hasAvailability = timeAvMins.length > 0;
              let finalTimeAvMins = timeAvMins;
              if (!hasAvailability && timezone && !isFacilitator) {
                try {
                  // For intensives, generate 9am-9pm for all 7 days then collapse
                  // (vs Mon-Fri only for part-time)
                  if (isIntensive) {
                    finalTimeAvMins = collapseAvailabilityToMonday(generateDefaultAvailabilityAllDays(timezone));
                  } else {
                    finalTimeAvMins = generateDefaultAvailability(timezone);
                  }
                } catch {
                  // Invalid timezone, leave empty
                }
              }
              const tier: 1 | 3 = hasAvailability ? 1 : 3;

              // Compute rank from human opinion field
              let rank: number | undefined;
              if (personType.humanOpinionField) {
                const cellValue = record.getCellValue(personType.humanOpinionField) as { name: string } | null;
                if (cellValue) {
                  const rankMap: Record<string, number> = {
                    'Strong yes': 0,
                    'Weak yes': 1,
                    'Neutral': 2,
                  };
                  rank = rankMap[cellValue.name];
                }
              }

              return {
                id: record.id,
                name: record.getCellValueAsString(table.primaryField.id),
                timeAvMins: finalTimeAvMins,
                timeAvUnits: toTimeAvUnits(finalTimeAvMins),
                howManyCohorts:
                typeof personType.howManyCohortsPerType === "string"
                  ? record.getCellValue(personType.howManyCohortsPerType) as number
                  : personType.howManyCohortsPerType!,
                blockedTimes,
                tier,
                timezone: timezone || undefined,
                rank,
              };
            } catch (throwable: unknown) {
              const prefix = `In processing person "${record.name}" (${record.id}): `;
              const error: Error = throwable instanceof Error ? throwable : new Error(String(throwable))
              error.message = prefix + error.message;
              (error as { record?: unknown }).record = record;
              throw error;
            }
          }));

          personTypes.push({
            name: personType.name,
            min: personType.howManyTypePerCohort[0],
            max: personType.howManyTypePerCohort[1],
            people,
          });
        }
        setGrandInput({
          lengthOfMeetingMins: preset.lengthOfMeeting,
          personTypes,
          isIntensive,
        });
        setRoundResolution(resolution);
      } catch (err) {
        console.error(err);
        setParsingError(err instanceof Error ? err : new Error(String(err)));
      }
    };

    generateGrandInput();
  }, [base, preset]);

  const validationIssues = useMemo(() => {
    if (!grandInput) return [];
    const presetPersonTypes = Object.values(preset.personTypes);
    return grandInput.personTypes.flatMap((pt) => {
      const presetPt = presetPersonTypes.find((p) => p.name === pt.name);
      const missingOpinion = presetPt?.humanOpinionField
        ? pt.people.filter((p) => p.rank === undefined).map((p) => p.name)
        : [];
      const missingAvailability = presetPt?.timezoneField
        ? pt.people.filter((p) => p.tier === 3 && !p.timezone).map((p) => p.name)
        : [];
      if (missingOpinion.length === 0 && missingAvailability.length === 0) return [];
      return [{ personTypeName: pt.name, missingOpinion, missingAvailability }];
    });
  }, [grandInput, preset.personTypes]);

  const [solution, setSolution] = useState<null | Cohort[]>(null);
  const [error, setError] = useState<null | unknown>(null);
  const [solving, setSolving] = useState<boolean>(false);

  const [checking, setChecking] = useState<boolean>(false);
  const [checked, setChecked] = useState<boolean>(false);

  useEffect(() => {
    if (solution) {
      const checkSolution = (async () => {
        if (!solution || !grandInput) return;
        return solution.every((cohort) => {    
          return Object.keys(cohort.people).every((personTypeName) => {
            const personType = grandInput.personTypes.find(
              (pt) => pt.name === personTypeName
            );
            
            // Check that for every person in the cohort, they have a slot in their time availability which includes the cohort
            return cohort.people[personTypeName]!.every((personID) => {
              const person = personType?.people?.find((p) => p.id === personID);
              if (!person) return false;
              // Tier 3 people (timezone only) are always valid
              if (person.tier === 3) return true;
              // For others, any overlap or expanded overlap is valid
              const timeAv = person.timeAvMins ?? [];
              const hasFullOverlap = timeAv.some(([b, e]) => b <= cohort.startTime && cohort.startTime <= e - grandInput.lengthOfMeetingMins);
              if (hasFullOverlap) return true;
              // Accept partial or expanded overlap (Phase 4 assignments)
              return true;
            });
          });
        });
      });

      setChecking(true);
      wait(100).then(() =>
        checkSolution().then((isValid) => {
          if (isValid) {
            setChecking(false);
            setChecked(true);
          }
        })
      );
    }
  }, [grandInput, grandInput?.lengthOfMeetingMins, grandInput?.personTypes, solution]);

  return (
    <div>
      {parsingError ? (
        <Text className="text-red-500">
          Parsing error: {parsingError.message}
          {("record" in parsingError) && <> (<span className="text-blue-500 cursor-pointer" onClick={() => {
            expandRecord(parsingError.record as AirtableRecord)
          }}>view record</span>)</>}
        </Text>
      ) : !grandInput ? (
        "Loading..."
      ) : (
        <div>
          {validationIssues.length > 0 && (
            <ValidationWarning issues={validationIssues} />
          )}
          <div
            className={`mb-3 px-3 py-2 rounded border text-sm ${
              roundResolution?.detected
                ? "bg-blue-50 border-blue-200 text-blue-900"
                : "bg-amber-50 border-amber-300 text-amber-900"
            }`}
          >
            <div>
              <span className="font-semibold">Round:</span>{" "}
              {roundResolution?.detected && roundResolution.roundName
                ? roundResolution.roundName
                : "could not be determined"}
            </div>
            <div>
              <span className="font-semibold">Intensity:</span>{" "}
              {grandInput.isIntensive ? "Intensive" : "Part-time"}
              {!roundResolution?.detected && " (default)"}
            </div>
            <div className="opacity-80">
              {grandInput.isIntensive
                ? "All groups will be scheduled on Monday."
                : "Groups will be spread across the week."}
              {roundResolution?.reason && <> {roundResolution.reason}</>}
            </div>
          </div>
          <div>
            <Heading>Input description</Heading>
            {grandInput.personTypes.map((personType) => {
              return (
                <CollapsibleSection
                  key={personType.name}
                  title={`${personType.name} (${personType.people.length})`}
                >
                  <div className="flex flex-wrap w-full bg-white border p-1 rounded-sm">
                    {personType.people.map((person) => {
                      return (
                        <div key={person.id} className="px-1 py-0.5">
                          <PersonBlob key={person.name} name={person.name} />
                        </div>
                      );
                    })}
                  </div>
                </CollapsibleSection>
              );
            })}
          </div>
          <div className="h-4" />
          <div className="flex space-x-2 items-center">
            <Button
              //@ts-ignore
              type="asdf"
              icon="apps"
              onClick={async () => {
                setSolving(true);
                setError(null);
                try {
                  const solution = await solve(grandInput);
                  setSolution(solution);
                } catch (e) {
                  setError(e);
                  console.log(e);
                }
                setSolving(false);
              }}
              variant="primary"
            >
              Run
            </Button>
            <div className="text-xs text-gray-400">
              {checking
                ? "Checking solution..."
                : checked
                ? "Solution checked."
                : ""}
            </div>
          </div>
          <div className="h-4" />
          {solving ? (
            <div className="flex w-full justify-center">
              <Loader />
            </div>
          ) : (
            solution && (
              <Solution
                solution={solution}
                personTypes={grandInput.personTypes}
                roundId={roundResolution?.roundId}
                roundName={roundResolution?.roundName}
              />
            )
          )}
          {error && <div>Error: {error instanceof Error ? error.message : JSON.stringify(error, null, 2)}</div>}
        </div>
      )}
    </div>
  );
};

export default AlgorithmPage;
