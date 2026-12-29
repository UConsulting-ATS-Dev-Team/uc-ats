-- Coffee chat voting: settings per cycle, tags and stars on a vote, table numbers.
-- Adds three tables and changes none. Re-runnable: applied by hand with
-- `prisma db execute` while DIRECT_URL is broken.
CREATE TABLE IF NOT EXISTS "coffee_chat_voting" (
    "cycleId" TEXT NOT NULL,
    "starsPerMember" INTEGER NOT NULL DEFAULT 3,
    "spots" INTEGER NOT NULL DEFAULT 16,
    "rounds" INTEGER NOT NULL DEFAULT 7,
    "closesAt" TIMESTAMP(3),
    "closedAt" TIMESTAMP(3),
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "rubric" JSONB NOT NULL DEFAULT '[]',
    "discussion" JSONB NOT NULL DEFAULT '{}',
    "remindersEnabled" BOOLEAN NOT NULL DEFAULT true,
    "endReminderSentAt" TIMESTAMP(3),
    "finalReminderSentAt" TIMESTAMP(3),
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "coffee_chat_voting_pkey" PRIMARY KEY ("cycleId"),
    CONSTRAINT "coffee_chat_voting_cycleId_fkey" FOREIGN KEY ("cycleId")
        REFERENCES "recruiting_cycles"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE IF NOT EXISTS "coffee_chat_marks" (
    "evaluationId" TEXT NOT NULL,
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "starred" BOOLEAN NOT NULL DEFAULT false,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "coffee_chat_marks_pkey" PRIMARY KEY ("evaluationId"),
    CONSTRAINT "coffee_chat_marks_evaluationId_fkey" FOREIGN KEY ("evaluationId")
        REFERENCES "interview_evaluations"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE IF NOT EXISTS "coffee_chat_tables" (
    "assignmentId" TEXT NOT NULL,
    "tableNumber" INTEGER NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "coffee_chat_tables_pkey" PRIMARY KEY ("assignmentId"),
    CONSTRAINT "coffee_chat_tables_assignmentId_fkey" FOREIGN KEY ("assignmentId")
        REFERENCES "interview_slot_assignments"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
