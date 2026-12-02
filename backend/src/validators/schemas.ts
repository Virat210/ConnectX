import { z } from 'zod';

export const registerSchema = z.object({
  body: z
    .object({
      fullName: z
        .string()
        .trim()
        .min(2, 'Full name must be at least 2 characters.')
        .max(80, 'Full name must be at most 80 characters.')
        .optional(),
      name: z
        .string()
        .trim()
        .min(2, 'Name must be at least 2 characters.')
        .max(80, 'Name must be at most 80 characters.')
        .optional(),
      email: z.string().trim().toLowerCase().email('Please enter a valid email address.'),
      password: z.string().min(8, 'Password must be at least 8 characters.'),
    })
    .refine((data) => Boolean(data.fullName || data.name), {
      message: 'Full name is required.',
      path: ['fullName'],
    }),
});

export const loginSchema = z.object({
  body: z.object({
    email: z.string().trim().toLowerCase().email('Please enter a valid email address.'),
    password: z.string().min(1, 'Password is required.'),
    rememberMe: z.boolean().optional(),
  }),
});

export const updateProfileSchema = z.object({
  body: z.object({
    fullName: z.string().min(2).max(80).optional(),
    title: z.string().max(100).optional(),
    organization: z.string().max(100).optional(),
    timezone: z.string().max(100).optional(),
    settings: z.record(z.any()).optional(),
    avatar: z.string().optional(),
    profileImage: z.string().optional(),
  }),
});

export const updatePasswordSchema = z.object({
  body: z.object({
    currentPassword: z.string().min(1, 'Current password is required.'),
    newPassword: z.string().min(8, 'New password must be at least 8 characters.'),
  }),
});

export const createMeetingSchema = z.object({
  body: z.object({
    title: z.string().min(1).max(120).optional(),
    description: z.string().max(500).optional(),
    scheduledAt: z.string().datetime().optional().nullable(),
    durationMinutes: z.coerce.number().min(5).max(480).optional(),
    passcode: z.string().max(20).optional(),
    requirePassword: z.boolean().optional(),
    meetingSettings: z
      .object({
        allowChat: z.boolean().optional(),
        allowScreenShare: z.boolean().optional(),
        muteOnJoin: z.boolean().optional(),
      })
      .optional(),
  }),
});

export const supportTicketSchema = z.object({
  body: z.object({
    name: z.string().min(2, 'Name is required').max(100),
    email: z.string().email('Valid email address is required'),
    subject: z.string().min(3, 'Subject is required').max(150),
    message: z.string().min(10, 'Message must be at least 10 characters').max(3000),
  }),
});
