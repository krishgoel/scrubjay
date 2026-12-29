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

export const SyncIcon = () => (
	<Icon>
		<path d="M13 8a5 5 0 1 1-1.500-3.500M13 2v3h-3" />
	</Icon>
);

export const ImportIcon = () => (
	<Icon>
		<path d="M8 10.500v-7.500M5 6l3-3 3 3M3 13h10" />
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

export const ActivityIcon = () => (
	<Icon>
		<path d="M1.75 8H4.5l2-4.75 3 9.5 2-4.75h2.75" />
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

export const MoreIcon = () => (
	<Icon>
		<circle cx="3.5" cy="8" r="0.6" fill="currentColor" />
		<circle cx="8" cy="8" r="0.6" fill="currentColor" />
		<circle cx="12.5" cy="8" r="0.6" fill="currentColor" />
	</Icon>
);

export const PencilIcon = () => (
	<Icon>
		<path d="M10.5 3 13 5.500 5.500 13H3v-2.500zM9 4.500 11.500 7" />
	</Icon>
);

export const ClockIcon = () => (
	<Icon>
		<circle cx="8" cy="8" r="5.5" />
		<path d="M8 5v3l2 1.500" />
	</Icon>
);

export const NoteIcon = () => (
	<Icon>
		<path d="M4 2.25h5.5L12.5 5v8a.75.75 0 0 1-.75.75H4a.75.75 0 0 1-.75-.75V3A.75.75 0 0 1 4 2.25ZM5.75 7.5h4.5M5.75 10.25h4.5" />
	</Icon>
);
