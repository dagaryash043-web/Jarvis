// Is Jarvis working right now? The desktop app keeps the PC awake meanwhile.
// Read from what each part already tracks, so a missed event cannot leave the
// PC awake for good.
export function isBusy({replies,subagents,schedules,gateways,projects}) {
  return replies.size>0 || subagents.active.size>0 || schedules.active.size>0 || (gateways.runs?.size||0)>0 ||
    projects.runningApps.size>0 || projects.jobs.list().some(job=>job.state==='Running');
}
