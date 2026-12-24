function Icon({ children }: { children: React.ReactNode }) {
	return (
		<svg
			width={16}
			height={16}
			viewBox="0 0 16 16"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.5"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
		>
			{children}
		</svg>
	);
}

export const SettingsIcon = () => (
	<Icon>
		<path d="M2.25 5H8.5M12 5h1.75M2.25 11H4M7.5 11h6.25" />
		<circle cx="10.25" cy="5" r="1.75" />
		<circle cx="5.75" cy="11" r="1.75" />
	</Icon>
);

export const BackIcon = () => (
	<Icon>
		<path d="M10 3.5 5.5 8l4.5 4.5" />
	</Icon>
);

export const SearchIcon = () => (
	<Icon>
		<circle cx="7" cy="7" r="4.25" />
		<path d="m10.25 10.25 3.25 3.25" />
	</Icon>
);

export const TodayIcon = () => (
	<Icon>
		<circle cx="8" cy="8" r="2.75" />
		<path d="M8 1.75v1.5M8 12.75v1.5M1.75 8h1.5M12.75 8h1.5M3.6 3.6l1 1M11.4 11.4l1 1M12.4 3.6l-1 1M4.6 11.4l-1 1" />
	</Icon>
);

export const MeetingsIcon = () => (
	<Icon>
		<circle cx="6" cy="5.5" r="2.25" />
		<path d="M2 13.25c.3-2.5 1.9-3.75 4-3.75s3.7 1.25 4 3.75M10.5 3.6a2.25 2.25 0 0 1 0 3.9M11.75 9.8c1.4.5 2.1 1.7 2.25 3.45" />
	</Icon>
);

export const ChatIcon = () => (
	<Icon>
		<path d="M3.5 3h9a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H7.25L4 13.5V11h-.5a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Z" />
	</Icon>
);

export const NotesIcon = () => (
	<Icon>
		<path d="M4 1.75h5.25l3 3v9.5H4z" />
		<path d="M9.25 1.75v3h3M6 8h4.25M6 10.75h4.25" />
	</Icon>
);

export const MemoryIcon = () => (
	<Icon>
		<path d="M4 2.25h8v11.5L8 11l-4 2.75z" />
	</Icon>
);

export const ProjectIcon = () => (
	<Icon>
		<path d="M2 4.5a1 1 0 0 1 1-1h3.25l1.5 1.75H13a1 1 0 0 1 1 1v5.25a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1z" />
	</Icon>
);

export const SourcesIcon = () => (
	<Icon>
		<path d="M8 2v7.25M5 6.5 8 9.5l3-3M2.5 10.5v2.25a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1V10.5" />
	</Icon>
);

export const ConnectedIcon = () => (
	<Icon>
		<path d="M5.5 1.75v3M10.5 1.75v3M4 4.75h8V7a4 4 0 0 1-8 0zM8 11v3.25" />
	</Icon>
);

export const MoreIcon = () => (
	<Icon>
		<circle cx="3.5" cy="8" r="0.6" fill="currentColor" />
		<circle cx="8" cy="8" r="0.6" fill="currentColor" />
		<circle cx="12.5" cy="8" r="0.6" fill="currentColor" />
	</Icon>
);
