import type { LaunchProps } from "@raycast/api";
import type { InstanceReference } from "./lib/config/instances";
import { SearchApplicationsView } from "./ui/SearchApplicationsView";

export default function SearchApplications({ launchContext }: LaunchProps<{ launchContext?: InstanceReference }>) {
  return <SearchApplicationsView reference={launchContext} />;
}
