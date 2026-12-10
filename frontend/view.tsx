import AirtableRecord from "@airtable/blocks/dist/types/src/models/record";
import type { Base, Table } from "@airtable/blocks/models";
import {
  expandRecord,
  Heading,
  Switch,
  useBase,
  useCursor,
  useGlobalConfig,
  useLoadable,
  useRecordById,
  useRecords,
  useWatchable
} from "@airtable/blocks/ui";
import React, { useEffect, useMemo, useState } from "react";
import { calculateScheduleOverlap, format, fromDate, Interval, parseIntervals } from "weekly-availabilities";
import { Preset } from ".";
import { getEmailFieldId, getFacilitatorBlockedTimes, getTargetRoundDates } from "../lib/facilitatorUtils";
import { Cohort } from "../lib/scheduler";
import { getOverlapUnits, toTimeAvUnits } from "../lib/util";
import { MINUTES_IN_UNIT } from "../lib/constants";
import { CohortBlob, PersonBlob } from "./components/Blobs";
import { TimeAvWidget, TimeAvWidgetProps } from "./components/TimeAvWidget";
import { PersonType } from "./setup";

/** Limits blocked times to rounds that overlap the viewed record's round, as the scheduler does. */
const getRoundDateFilter = async (
  base: Base,
  record: AirtableRecord,
  iterationFieldId: string | undefined,
  cohortsTable: Table,
  preset: Preset,
) => {
  const linkedRound = iterationFieldId ? record.getCellValue(iterationFieldId) as Array<{ id: string }> | null : null;
  const round = await getTargetRoundDates(base, linkedRound?.[0]?.id ?? null, cohortsTable, preset);
  return round ? { targetRoundDates: { start: round.start, end: round.end } } : {};
};

const ViewPerson: React.FC<{ tableId: string, recordId: string }> = ({ tableId, recordId }) => {
  const globalConfig = useGlobalConfig();
  const selectedPreset = globalConfig.get("selectedPreset") as string;
  const path = ["presets", selectedPreset];
  const preset = globalConfig.get([...path]) as Preset;

  const base = useBase();

  const table = base.getTableByIdIfExists(tableId)!;
  const record = useRecordById(table, recordId)!;

  const personType: PersonType = Object.values(preset.personTypes)
    .find((pt) => pt.sourceTable === tableId)!;

  const personTimeAv = parseIntervals(record.getCellValueAsString(personType.timeAvField!));

  const [overlapType, setOverlapType] = useState<"full" | "partial">("full");

  const cohortsTable = base.getTableByIdIfExists(preset.cohortsTable!)!;

  const emailFieldId = getEmailFieldId(cohortsTable, preset);

  const rawCohorts = useRecords(cohortsTable, {
    fields: [
      preset.cohortsTableStartDateField,
      preset.cohortsTableEndDateField,
      preset.cohortsIterationField,
      preset.cohortsBucketField,
      personType.cohortsTableField,
      preset.facilitatorEmailLookupField,
    ].filter(Boolean) as string[],
  });

  const [facilitatorBlockedTimes, setFacilitatorBlockedTimes] = useState<Interval[]>([]);

  useEffect(() => {
    if (!emailFieldId) {
      setFacilitatorBlockedTimes([]);
      return;
    }

    const fetchBlockedTimes = async () => {
      const facilitatorEmail = record.getCellValueAsString(emailFieldId);
      const times = await getFacilitatorBlockedTimes({
        base,
        facilitatorEmail,
        preset,
        ...(await getRoundDateFilter(base, record, personType.iterationField, cohortsTable, preset)),
      });

      setFacilitatorBlockedTimes(times);
    }

    fetchBlockedTimes();
  }, [base, record, cohortsTable, preset, emailFieldId, personType.iterationField]);

  const cohortsWithTimes = rawCohorts.flatMap((cohort) => {
    const meetingDates = [
      // getCellValueAsString returns something that can't be parsed by the date constructor
      // this returns an ISO timestamp that can
      new Date(cohort.getCellValue(preset.cohortsTableStartDateField!) as string),
      new Date(cohort.getCellValue(preset.cohortsTableEndDateField!) as string),
    ];

    if (meetingDates.some(d => isNaN(d.getTime()))) {
      return [];
    }

    return {
      id: cohort.id,
      name: cohort.name,
      iteration: cohort.getCellValueAsString(preset.cohortsIterationField!),
      timeAv: meetingDates.map((d) => fromDate(d)) as Interval,
      bucket: preset.cohortsBucketField ? cohort.getCellValueAsString(preset.cohortsBucketField) : "Unknown",
      participantCount: (cohort.getCellValue(personType.cohortsTableField!) as string[])?.length,
    };
  });

  const iterationCohorts = cohortsWithTimes.filter(c => c.iteration === record.getCellValueAsString(personType.iterationField!))

  const cohortsFull = iterationCohorts.filter((cohort) => {
    const [mb, me] = cohort.timeAv;
    return personTimeAv.some(([b, e]) => mb >= b && me <= e);
  });

  const cohortsPartial = iterationCohorts.filter((cohort) => {
    const [mb, me] = cohort.timeAv;
    return personTimeAv.some(
      ([b, e]) => (mb >= b && mb < e) || (me > b && me <= e)
    );
  });

  const [hoveredCohort, setHoveredCohort] = useState<typeof iterationCohorts[number] | null>(null);

  if (personTimeAv.length === 0) {
    return (
      <div className="text-gray-700">
        Participant hasn&apos;t filled out the time availability form.
      </div>
    );
  } else {
    return (
      <div>
        <Heading>
          {record.name} ({personType.name})
        </Heading>
        <TimeAvWidget
          availabilities={[{
            intervals: personTimeAv,
            class: "bg-green-500",
          }, { intervals: facilitatorBlockedTimes,
            class: "bg-red-500",
            opacity: 0.9,
          }, {
            intervals: hoveredCohort ? [hoveredCohort.timeAv] : [],
            class: "bg-purple-500",
            opacity: 0.7,
          }]}
        />
        <div className="h-4" />
        <div className="flex items-center space-x-3">
          <Heading size="small" className="flex-1">Overlap with cohorts</Heading>
          <Switch
            value={overlapType === "full"}
            onChange={(value) => setOverlapType(value ? "full" : "partial")}
            label={overlapType === "full" ? "Full" : "Partial"}
            width="auto"
          />
        </div>
        <span className="text-xs text-gray-500">
          {hoveredCohort ? `Overlaying cohort ${hoveredCohort.name}` : "Hover over a cohort to view its overlap"}
        </span>
        <div className="h-2" />
        <div className="w-full rounded border border-solid border-gray-200 overflow-auto">
          <div className="flex bg-slate-100 p-1 font-medium">
            <div style={{ flex: "3 1 0" }}>Cohort</div>
            <div style={{ flex: "2 1 0" }}>Bucket</div>
            <div style={{ flex: "1 1 0" }}># participants</div>
            <div style={{ flex: "1 1 0" }}>Meeting time</div>
          </div>
          <div className="w-full bg-white divide-y divide-gray-200">
            {(overlapType === "full" ? cohortsFull : cohortsPartial).map(
              (cohort) => {
                return (
                  <div
                    key={cohort.id}
                    className="flex p-1 items-center cursor-pointer hover:bg-slate-50 hover:text-gray-600"
                    onMouseEnter={() => setHoveredCohort(cohort)}
                    onMouseLeave={() => setHoveredCohort(null)}
                  >
                    <div
                      className="flex"
                      style={{ flex: "3 1 0" }}
                      onClick={() =>
                        expandRecord(rawCohorts.find((c) => c.id === cohort.id)!)
                      }
                    >
                      <CohortBlob name={cohort.name} />
                    </div>
                    <div style={{ flex: "2 1 0" }}>
                      {cohort.bucket}
                    </div>
                    <div style={{ flex: "1 1 0" }}>{cohort.participantCount}</div>
                    <div style={{ flex: "1 1 0" }}>
                      {format(cohort.timeAv).replace(" ", " – ")}
                    </div>
                  </div>
                );
              }
            )}
          </div>
        </div>
      </div>
    );
  }
};

export const ViewCohort = ({ cohort, facilitatorBlockedTimes }: { cohort: Cohort; facilitatorBlockedTimes: Interval[] | undefined }) => {
  const globalConfig = useGlobalConfig();
  const selectedPreset = globalConfig.get("selectedPreset") as string;
  const path = ["presets", selectedPreset];
  const preset = globalConfig.get([...path]) as Preset;

  const base = useBase();

  const [hoveredPerson, setHoveredPerson] = useState<null | (AirtableRecord & { timeAv: Interval[] })>(null);

  useEffect(() => {
    setHoveredPerson(null);
  }, [cohort]);

  const peopleRecords: { [personTypeId: string]: (AirtableRecord & { timeAv: Interval[] })[] } = {};
  const allPeople = Object.keys(cohort.people).reduce<(AirtableRecord & { timeAv: Interval[] })[]>((acc, personTypeName) => {
    const personTypeId = Object.keys(preset.personTypes).find(
      (id) => preset.personTypes[id]?.name === personTypeName
    )!;
    const personType = preset.personTypes[personTypeId]!;

    const table = base.getTableByIdIfExists(personType.sourceTable!)!;

    // TODO: we shouldn't use a hook here
    // If the set of person types changes, there will be undefined behaviour!
    // In practice this is very rare though
    // eslint-disable-next-line react-hooks/rules-of-hooks
    const records = useRecords(table) as (AirtableRecord & { timeAv: Interval[] })[];
    peopleRecords[personTypeId] = records;
    const people = cohort.people[personTypeName]!.map((personID) => {
      const person = records.find((person) => person.id === personID)!
      person.timeAv = parseIntervals(person.getCellValueAsString(personType.timeAvField!));
      return person;
    });
    return [...acc, ...people];
  }, []);

  // Compute personTiers on the fly if not already provided (e.g., viewing from Airtable)
  const personTiers = useMemo(() => {
    if (cohort.personTiers) return cohort.personTiers;
    const tiers: Record<string, 1 | 2 | 3> = {};
    const meetingLengthMins = cohort.endTime - cohort.startTime;
    const meetingLengthUnits = meetingLengthMins / MINUTES_IN_UNIT;
    const timeUnit = cohort.startTime / MINUTES_IN_UNIT;
    for (const person of allPeople) {
      const units = toTimeAvUnits(person.timeAv);
      const overlap = getOverlapUnits(units, timeUnit, meetingLengthUnits);
      if (overlap >= meetingLengthUnits) {
        tiers[person.id] = 1;
      } else if (overlap >= 1) {
        tiers[person.id] = 2;
      } else {
        tiers[person.id] = 3;
      }
    }
    return tiers;
  }, [cohort, allPeople]);

  useEffect(() => {
    const f = (e: KeyboardEvent) => {
      if (e.key == "ArrowLeft" || e.key == "ArrowRight") {
        e.preventDefault();

        if (e.key === "ArrowRight") {
          if (!hoveredPerson) {
            setHoveredPerson(allPeople[0]!);
          } else {
            const index = allPeople.indexOf(hoveredPerson);
            if (index < allPeople.length - 1) {
              setHoveredPerson(allPeople[index + 1]!);
            }
          }
        }

        if (e.key === "ArrowLeft") {
          if (!hoveredPerson) {
            setHoveredPerson(allPeople[allPeople.length - 1]!);
          } else {
            const index = allPeople.indexOf(hoveredPerson);
            if (index > 0) {
              setHoveredPerson(allPeople[index - 1]!);
            }
          }
        }
      }
    };
    window.addEventListener("keydown", f);
    return () => window.removeEventListener("keydown", f);
  // TODO: correct dependencies after nested useRecord call above is removed
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hoveredPerson]);

  const availabilitiesByCount = useMemo(() => {
    const combinedIntervals = calculateScheduleOverlap(allPeople.map(({ timeAv }) => timeAv));
    return combinedIntervals.reduce<{ [count: number]: Interval[] }>((acc, cur) => {
      acc[cur.count] = acc[cur.count] ?? []
      acc[cur.count]!.push(cur.interval)
      return acc;
    }, {});
  }, [allPeople]);

  const [showAgreedTime, setShowAgreedTime] = useState(true);
  const [showFacilitatorBlockedTimes, setShowFacilitatorBlockedTimes] = useState(true);

  const availabilities: TimeAvWidgetProps["availabilities"] = useMemo(() => [
    (hoveredPerson ? [{
      intervals: hoveredPerson.timeAv,
      class: "bg-green-500",
      opacity: 0.3,
    }] : Object.entries(availabilitiesByCount).map(([count, intervals]) => ({
      intervals,
      class: "bg-green-500",
      opacity: parseInt(count) / allPeople.length,
    }))),
    (showFacilitatorBlockedTimes ? [{
      intervals: facilitatorBlockedTimes ?? [],
      class: "bg-red-500",
      opacity: 0.9,
    }] : []),
    (showAgreedTime ? [{
      intervals: [[cohort.startTime, cohort.endTime]] as Interval[],
      class: "bg-purple-500",
    }] : []),
  ].flat(1), [hoveredPerson, availabilitiesByCount, allPeople.length, showFacilitatorBlockedTimes, facilitatorBlockedTimes, showAgreedTime, cohort.startTime, cohort.endTime]);

  return (
    <>
      <div className="flex">
        <div className="w-28 shrink-0 font-semibold">Meeting time:</div>
        <div>
          {format([cohort.startTime, cohort.endTime])}
        </div>
      </div>
      {Object.entries(preset.personTypes).map(([personTypeId, personType]) => {
        return (
          <div key={personTypeId} className="flex">
            <div className="w-28 shrink-0 font-semibold">
              {personType.name}s:
            </div>
            <div className="flex flex-wrap">
              {cohort.people[personType.name]!.map((personID) => {
                const person = peopleRecords[personTypeId]!.find(
                  (person) => person.id === personID
                )!;

                return (
                  <div
                    key={personID}
                    onMouseEnter={() => {
                      setHoveredPerson(person);
                    }}
                    onMouseLeave={() => {
                      setHoveredPerson(null);
                    }}
                    className={
                      "px-1 py-0.5 cursor-default hover:text-slate-500 " +
                      (hoveredPerson === person ? "text-slate-500" : "")
                    }
                  >
                    <PersonBlob key={personID} name={person.name} tier={personTiers[personID]} />
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}
      <div>
        <span className="text-xs text-gray-400">
          {hoveredPerson
            ? `Overlaying ${hoveredPerson.name}`
            : "Hover over someone to view their individual availability"}
        </span>
        <TimeAvWidget availabilities={availabilities} />
        <Switch
            value={showAgreedTime}
            onChange={(value) => setShowAgreedTime(value)}
            label={"Show agreed time"}
            width="auto"
          />
        <Switch
          value={showFacilitatorBlockedTimes}
          onChange={(value) => setShowFacilitatorBlockedTimes(value)}
          label={"Show facilitator blocked times"}
          width="auto"
        />
      </div>
    </>
  );
};

const ViewCohortWrapper = ({ recordId }: { recordId: string }) => {
  const globalConfig = useGlobalConfig();
  const selectedPreset = globalConfig.get("selectedPreset") as string;
  const path = ["presets", selectedPreset];
  const preset = globalConfig.get([...path]) as Preset;

  const base = useBase();
  const cohortsTable = base.getTableByIdIfExists(preset.cohortsTable!)!;
  const cohortRecord = useRecordById(cohortsTable, recordId)!;

  const people: Record</* personType */ string, string[]> = {};
  for (const personType of Object.values(preset.personTypes)) {
    people[personType.name] = (
      cohortRecord.getCellValue(personType.cohortsTableField!) as any[]
    ).map(({ id }: { id: string }) => id);
  }

  const cohort: Cohort = {
    startTime: fromDate(new Date(cohortRecord.getCellValue(preset.cohortsTableStartDateField!) as string)),
    endTime: fromDate(new Date(cohortRecord.getCellValue(preset.cohortsTableEndDateField!) as string)),
    people,
  };

  const [facilitatorBlockedTimes, setFacilitatorBlockedTimes] = useState<Interval[]>([]);

  useEffect(() => {
    const fetchBlockedTimes = async () => {
      const facilitatorEmail = preset.facilitatorEmailLookupField
        ? cohortRecord.getCellValueAsString(preset.facilitatorEmailLookupField)
        : undefined;

      if (!facilitatorEmail) {
        setFacilitatorBlockedTimes([]);
        return;
      }

      const times = await getFacilitatorBlockedTimes({
        base,
        facilitatorEmail,
        preset,
        ...(await getRoundDateFilter(base, cohortRecord, preset.cohortsIterationField, cohortsTable, preset)),
      });

      setFacilitatorBlockedTimes(times);
    };

    fetchBlockedTimes();
  }, [base, cohortRecord, cohortsTable, preset]);

  return <ViewCohort cohort={cohort} facilitatorBlockedTimes={facilitatorBlockedTimes} />;
};

const ViewPage = () => {
  const globalConfig = useGlobalConfig();
  const cursor = useCursor();

  useLoadable(cursor);
  useWatchable(cursor, ["selectedRecordIds"]);

  const selectedPreset = globalConfig.get("selectedPreset") as string;
  const path = ["presets", selectedPreset];
  const preset = globalConfig.get([...path]) as Preset;

  const base = useBase();

  const personTables = Object.values(preset.personTypes).map((personType) => personType.sourceTable!);
  const configuredTables = [preset.cohortsTable!, ...personTables];

  const helpText = `Go to any of your configured tables (${configuredTables
    .map((tid) => base.getTableByIdIfExists(tid)!.name)
    .join(", ")}) and select any record (by clicking on any cell).`;

  if (cursor.selectedRecordIds.length === 0) {
    return (
      <div className="space-y-2 text-gray-700">
        <p>No records selected.</p>
        <p>{helpText}</p>
      </div>
    );
  } else if (!configuredTables.some((tid) => tid === cursor.activeTableId)) {
    return (
      <div className="space-y-2 text-gray-700">
        <p>Current table is not configured.</p>
        <p>{helpText}</p>
      </div>
    );
  } else if (personTables.some((tid) => tid === cursor.activeTableId)) {
    return (
      <ViewPerson
        tableId={cursor.activeTableId!}
        recordId={cursor.selectedRecordIds[0]!}
      />
    );
  } else {
    return <ViewCohortWrapper recordId={cursor.selectedRecordIds[0]!} />;
  }
};

export default ViewPage;
