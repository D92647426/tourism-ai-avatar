package com.guide.controller;

import org.springframework.stereotype.Controller;
import org.springframework.web.bind.annotation.GetMapping;

/** REQ-067. Public entry points for the campus assistant and the legacy scenic guide. */
@Controller
public final class PageEntryController {
    @GetMapping("/")
    public String campus() { return "redirect:/campus.html"; }

    @GetMapping("/scenic")
    public String scenic() { return "redirect:/index.html"; }
}
