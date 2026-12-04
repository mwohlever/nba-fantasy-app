export type AdminMenuLink = {
  href: string;
  label: string;
};

export type AdminMenuGroup = {
  label: string;
  links: AdminMenuLink[];
};


function getCommissionerLinks(sport: string): AdminMenuLink[] {
  return [
    {
      href: sport === "bracket-challenge" ? "/admin/bracket-challenge" : "/admin",
      label: "Commissioner Center",
    },

    {
      href:
        "/admin/groups?view=commissioner",

      label:
        "Group Settings",
    },
  ];
}


export function getAdminMenuGroups(
  sport: string,
  isSuperAdmin = false,
): AdminMenuGroup[] {
  const groups: AdminMenuGroup[] = [];


  if (
    isSuperAdmin
  ) {
    groups.push({
      label: "Super Admin",

      links: [
        {
          href: "/admin/platform",
          label: "Super Admin Center",
        },
      ],
    });
  }


  groups.push({
    label: "Commissioner",

    links:
      getCommissionerLinks(sport),
  });


  return groups;
}
